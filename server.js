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

// --- AVISO DE INCERTEZA: Express 4.x NAO captura sozinho uma excecao/rejeicao
// assincrona lancada dentro de uma rota "async (req, res) => {...}". Se isso
// acontecer sem try/catch, a requisicao pode travar sem resposta (nada e
// enviado ao cliente) e, dependendo da versao do Node, pode ate derrubar o
// processo inteiro sem imprimir nada de util no log antes de morrer. Os dois
// handlers abaixo sao uma rede de seguranca: garantem que QUALQUER erro desse
// tipo apareca no log do Render em vez de falhar em silencio. Isso NAO impede
// que a causa raiz aconteca (ex.: uma instabilidade de rede com o Turso), mas
// faz ela aparecer no log para diagnostico, e evita que o processo morra. ---
process.on('unhandledRejection', (reason) => {
  console.error('ERRO NAO TRATADO (unhandledRejection):', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('ERRO NAO TRATADO (uncaughtException):', err && err.stack ? err.stack : err);
});

// Envolve uma rota async para garantir que qualquer erro caia no catch abaixo
// em vez de virar um unhandledRejection silencioso.
function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch((err) => {
      console.error(`Erro na rota ${req.method} ${req.path}:`, err && err.stack ? err.stack : err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'internal_error' });
      }
    });
  };
}

app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());

// --- Identidade por dispositivo: sem login, sem e-mail. Na primeira visita
// (ex.: quando a pessoa instala o app a partir da pagina de entrega), gera
// um ID aleatorio e grava num cookie de longa duracao. Isso basta para
// manter historico de conversa e limite diario por instalacao. ---
app.use(asyncRoute(async (req, res, next) => {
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
}));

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
const requireEmail = asyncRoute(async (req, res, next) => {
  const email = await identity.getDeviceEmail(req.deviceId);
  if (!email) {
    return res.status(403).json({ error: 'email_required' });
  }
  next();
});

// --- Registrar o e-mail (qualquer formato valido, sem confirmar nada) ---
app.post('/api/claim-email', emailLimiter, asyncRoute(async (req, res) => {
  const { email } = req.body || {};
  if (!identity.isValidEmailFormat(email)) {
    return res.status(400).json({ error: 'invalid_email' });
  }
  await identity.setDeviceEmail(req.deviceId, email);
  res.json({ ok: true });
}));

// --- Status (uso diario restante, e se o e-mail ja foi informado) ---
app.get('/api/me', asyncRoute(async (req, res) => {
  res.json({
    hasEmail: Boolean(await identity.getDeviceEmail(req.deviceId)),
    dailyLimit: usage.DAILY_LIMIT,
    usedToday: await usage.getUsage(req.deviceId),
    remainingToday: await usage.remaining(req.deviceId),
  });
}));

// --- Historico de conversa ---
app.get('/api/history', requireEmail, asyncRoute(async (req, res) => {
  const rows = await db.all(
    'SELECT role, content, created_at FROM messages WHERE device_id = ? ORDER BY id ASC',
    [req.deviceId],
  );
  res.json({ messages: rows });
}));

// --- ROTA TEMPORARIA DE DIAGNOSTICO (17/12/2026) ---
// So existe para descobrir se o travamento ao chamar o Gemini e especifico
// da rede do Render (e nao da chave nem do nosso codigo - ja confirmamos via
// curl direto do computador do Sings que a chave funciona e responde rapido).
// Faz uma unica chamada simples e direta ao Gemini, SEM passar pelo
// llm.js (sem retry, sem thinkingConfig), com timeout curto, e devolve
// quanto tempo levou e o que aconteceu. Protegida por um parametro simples
// (?secret=) so pra nao ficar aberta para qualquer um gastar cota da chave.
// REMOVER esta rota depois que o diagnostico terminar.
app.get('/api/debug/gemini-ping', asyncRoute(async (req, res) => {
  if (req.query.secret !== (process.env.DEBUG_SECRET || 'dr-nerve-debug-2026')) {
    return res.status(404).end();
  }
  const apiKey = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL || 'gemini-3.8-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const started = Date.now();
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'oi' }] }] }),
      signal: AbortSignal.timeout(15000),
    });
    const elapsedMs = Date.now() - started;
    const bodyText = await r.text().catch(() => '(falha ao ler corpo)');
    res.json({ ok: r.ok, status: r.status, elapsedMs, bodyPreview: bodyText.slice(0, 300) });
  } catch (err) {
    const elapsedMs = Date.now() - started;
    res.json({ ok: false, status: 0, elapsedMs, error: `${err.name}: ${err.message}` });
  }
}));

// --- Enviar mensagem no chat ---
app.post('/api/chat', chatLimiter, requireEmail, asyncRoute(async (req, res) => {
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
}));

// --- Rede de seguranca final: qualquer erro que ainda chegue ate aqui (ex.:
// um throw sincrono dentro de uma rota) e logado e respondido como JSON em
// vez de virar a pagina de erro padrao (HTML) do Express. ---
app.use((err, req, res, next) => {
  console.error(`Erro nao tratado em ${req.method} ${req.path}:`, err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'internal_error' });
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
