require('dotenv').config();

const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const db = require('./lib/db');
const identity = require('./lib/identity');
const usage = require('./lib/usage');
const knowledge = require('./lib/knowledge');
const llm = require('./lib/llm');
const { buildSystemPrompt } = require('./lib/systemPrompt');

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = parseInt(process.env.MAX_MESSAGE_LENGTH || '1000', 10);
const IS_PROD = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());

// --- Identidade por dispositivo: sem login, sem e-mail. Na primeira visita
// (ex.: quando a pessoa instala o app a partir da pagina de entrega), gera
// um ID aleatorio e grava num cookie de longa duracao. Isso basta para
// manter historico de conversa e limite diario por instalacao. ---
app.use(async (req, res, next) => {
  let deviceId = req.cookies.device_id;
  if (!deviceId) {
    deviceId = identity.newDeviceId();
    res.cookie('device_id', deviceId, {
      httpOnly: true,
      secure: IS_PROD,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 365 * 5, // 5 anos - e o "dono" da instalacao
    });
  }
  try {
    await identity.ensureDevice(deviceId);
  } catch (err) {
    console.error('Erro ao garantir registro de dispositivo:', err.message);
  }
  req.deviceId = deviceId;
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// --- Rate limiting: protege contra abuso e custo de LLM fora de controle ---
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_CHAT_PER_MIN || '20', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
});

const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
});

// --- Gate de e-mail: NAO e verificacao de compra de verdade (nao confere
// se o e-mail existe nem se foi o usado na compra). E so uma etapa para o
// app nao parecer "livre para qualquer um" - ver nota em lib/identity.js. ---
async function requireEmail(req, res, next) {
  const email = await identity.getDeviceEmail(req.deviceId);
  if (!email) {
    return res.status(403).json({ error: 'email_required' });
  }
  next();
}

// --- Registrar o e-mail (qualquer formato valido, sem confirmar nada) ---
app.post('/api/claim-email', emailLimiter, async (req, res) => {
  const { email } = req.body || {};
  if (!identity.isValidEmailFormat(email)) {
    return res.status(400).json({ error: 'invalid_email' });
  }
  await identity.setDeviceEmail(req.deviceId, email);
  res.json({ ok: true });
});

// --- Status (uso diario restante, e se o e-mail ja foi informado) ---
app.get('/api/me', async (req, res) => {
  res.json({
    hasEmail: Boolean(await identity.getDeviceEmail(req.deviceId)),
    dailyLimit: usage.DAILY_LIMIT,
    usedToday: await usage.getUsage(req.deviceId),
    remainingToday: await usage.remaining(req.deviceId),
  });
});

// --- Historico de conversa ---
app.get('/api/history', requireEmail, async (req, res) => {
  const rows = await db.all(
    'SELECT role, content, created_at FROM messages WHERE device_id = ? ORDER BY id ASC',
    [req.deviceId],
  );
  res.json({ messages: rows });
});

// --- Enviar mensagem no chat ---
app.post('/api/chat', chatLimiter, requireEmail, async (req, res) => {
  const { message } = req.body || {};
  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'message_required' });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(413).json({ error: 'message_too_long', maxLength: MAX_MESSAGE_LENGTH });
  }

  if (!(await usage.canSendMessage(req.deviceId))) {
    return res.status(429).json({
      error: 'daily_limit_reached',
      dailyLimit: usage.DAILY_LIMIT,
    });
  }

  const history = await db.all(
    'SELECT role, content FROM messages WHERE device_id = ? ORDER BY id ASC',
    [req.deviceId],
  );

  const contextBlock = knowledge.buildContextBlock(message);
  const systemPrompt = buildSystemPrompt({ contextBlock });

  let reply;
  try {
    reply = await llm.getChatCompletion({
      systemPrompt,
      history,
      userMessage: message,
      contextUsed: contextBlock,
    });
  } catch (err) {
    console.error('Erro ao chamar o provedor de LLM:', err.message);
    return res.status(502).json({ error: 'llm_error', detail: err.message });
  }

  const nowIso = new Date().toISOString();
  await db.run('INSERT INTO messages (device_id, role, content, created_at) VALUES (?, ?, ?, ?)', [req.deviceId, 'user', message, nowIso]);
  await db.run('INSERT INTO messages (device_id, role, content, created_at) VALUES (?, ?, ?, ?)', [req.deviceId, 'assistant', reply, nowIso]);

  await usage.recordMessage(req.deviceId);

  res.json({
    reply,
    remainingToday: await usage.remaining(req.deviceId),
  });
});

async function start() {
  await db.init();

  app.listen(PORT, () => {
    console.log(`Dr. Nerve Mate rodando em http://localhost:${PORT}`);
    console.log(`Banco: ${process.env.TURSO_DATABASE_URL ? 'Turso (remoto, persistente)' : 'arquivo local (data/app.db)'}`);
    console.log(`Provedor de LLM: ${llm.PROVIDER} (modelo: ${llm.MODEL})`);
    if (!process.env.LLM_API_KEY || process.env.LLM_API_KEY === 'coloque_sua_chave_aqui') {
      console.log('Nenhuma LLM_API_KEY configurada -> rodando em modo MOCK (respostas simuladas).');
    }
  });
}

start();
