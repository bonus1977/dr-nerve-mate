// Cliente de LLM plugavel (OpenAI ou Gemini, via variavel de ambiente).
//
// AVISO DE INCERTEZA: os endpoints e formatos de request/response abaixo sao
// os que eu conheço para essas APIs, mas APIs de LLM mudam com frequencia.
// Nao tenho certeza de que estes sao os formatos mais atuais - confira a
// documentacao oficial antes de usar com uma chave real:
//   OpenAI: https://platform.openai.com/docs/api-reference/chat
//   Gemini: https://ai.google.dev/gemini-api/docs
// Se uma chamada falhar com erro 404/400 relacionado ao formato, o mais
// provavel e que o endpoint ou o schema mudou desde que este codigo foi
// escrito.

const PROVIDER = (process.env.LLM_PROVIDER || 'openai').toLowerCase();
const API_KEY = process.env.LLM_API_KEY;
// AVISO DE INCERTEZA: a Qwen (Alibaba Cloud Model Studio) e outros provedores
// "estilo OpenAI" (ex.: DeepSeek) usam o MESMO formato de request/response
// da API da OpenAI - so muda a URL base, a chave e o nome do modelo. Por
// isso, em vez de criar um provider novo, deixamos LLM_PROVIDER=openai e so
// trocamos LLM_BASE_URL. Confirmado via documentacao oficial da Alibaba Cloud
// (17/12/2026): endpoint internacional (Singapura) e
// https://dashscope-intl.aliyuncs.com/compatible-mode/v1 - termina em /v1,
// sem /chat/completions no final (isso e adicionado abaixo).
const BASE_URL = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
// AVISO DE INCERTEZA: o Google vem descontinuando modelos do Gemini com
// frequencia muito alta (confirmado em producao: gemini-1.5-flash e depois
// gemini-2.0-flash pararam de funcionar no mesmo dia, 16/12/2026). Segundo
// o changelog oficial do Google (ai.google.dev/gemini-api/docs/changelog,
// entrada de 8 de outubro de 2026), gemini-3.7-flash foi descontinuado e
// substituido por gemini-3.8-flash, que esta listado como GA (estavel)
// desde 2 de setembro de 2026. Uso esse como padrao agora, mas nao tenho
// certeza absoluta de que ainda vai ser o atual quando voce ler isto - a
// pesquisa que fiz trouxe paginas com informacoes conflitantes entre si
// (provavelmente cache/localizacao diferentes), entao e uma fonte
// imperfeita. Por isso adicionei abaixo (listAvailableModels) uma consulta
// automatica que roda se a chamada falhar com 404: ela pergunta direto pra
// API do Google, com a propria chave configurada, quais modelos estao
// REALMENTE disponiveis agora - o log vai mostrar a lista real em vez de
// eu continuar chutando nomes.
const MODEL = process.env.LLM_MODEL || (PROVIDER === 'gemini' ? 'gemini-3.8-flash' : 'gpt-4o-mini');

// Controles de custo: limita o tamanho da resposta e quantas mensagens do
// historico sao reenviadas a cada chamada (historico inteiro = custo
// crescente a cada mensagem). Ajuste pelo .env conforme o orcamento.
// AVISO DE INCERTEZA: confirmado em producao (17/12/2026) que o gemini-3.8-flash
// e um modelo "pensante" - por padrao ele usa thinking_level HIGH (raciocinio
// interno invisivel antes de escrever a resposta), e esses tokens de
// "pensamento" contam dentro do mesmo limite de maxOutputTokens. Com o limite
// baixo (400) configurado antes, o modelo gastava quase tudo pensando e sobrava
// pouco pra resposta visivel - por isso as respostas vinham cortadas cedo demais
// E demoravam mais (o pensamento extra consome tempo). Aumentei o limite e
// reduzi o nivel de pensamento (thinkingLevel LOW) abaixo, pensado pra um chat
// de perguntas e respostas simples, que nao precisa de raciocinio complexo.
const MAX_OUTPUT_TOKENS = parseInt(process.env.LLM_MAX_OUTPUT_TOKENS || '700', 10);
const MAX_HISTORY_MESSAGES = parseInt(process.env.LLM_MAX_HISTORY_MESSAGES || '12', 10);
const GEMINI_THINKING_LEVEL = process.env.GEMINI_THINKING_LEVEL || 'LOW';

function trimHistory(history) {
  return history.slice(-MAX_HISTORY_MESSAGES);
}

// Mesmo esquema de retry usado no Gemini (ver callGemini abaixo): tenta de
// novo em erro transitorio (429/503) ou falta de resposta (timeout/erro de
// rede), ate MAX_RETRIES vezes, com espera crescente entre tentativas.
async function callOpenAI({ systemPrompt, history, userMessage }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...trimHistory(history).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: userMessage },
  ];

  const body = JSON.stringify({
    model: MODEL,
    messages,
    temperature: 0.4,
    max_tokens: MAX_OUTPUT_TOKENS,
  });

  let lastErrText = '';
  let lastStatus = 0;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res;
    try {
      res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (networkErr) {
      lastStatus = 0;
      lastErrText = `sem resposta de ${BASE_URL} em ${REQUEST_TIMEOUT_MS / 1000}s (${networkErr.name}: ${networkErr.message})`;
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      break;
    }

    if (res.ok) {
      const data = await res.json();
      return data.choices?.[0]?.message?.content ?? '';
    }

    lastStatus = res.status;
    lastErrText = await res.text().catch(() => '');

    const canRetry = RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES;
    if (canRetry) {
      await sleep(RETRY_DELAY_MS * (attempt + 1));
      continue;
    }
    break;
  }

  throw new Error(`Erro na API (${BASE_URL}, status ${lastStatus}): ${lastErrText}`);
}

// Consulta a propria API do Google (com a chave configurada) para saber
// quais modelos estao de fato disponiveis e suportam generateContent.
// So roda quando ja deu erro 404, como diagnostico - nao adiciona custo
// no caminho normal (chamadas bem-sucedidas nao passam por aqui).
async function listAvailableModels() {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${API_KEY}`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const names = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''));
    return names;
  } catch (e) {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Quantas vezes tenta de novo quando o Gemini responde 503 (sobrecarregado)
// ou 429 (rate limit do lado do Google), e quanto tempo espera entre as
// tentativas. Erro transitorio e comum em contas gratuitas; nao precisa
// mostrar erro pro usuario se a segunda ou terceira tentativa funcionar.
// AVISO DE INCERTEZA / CORRECAO IMPORTANTE (17/12/2026): descoberto em
// producao que uma chamada ao Gemini pode simplesmente nunca retornar - nem
// sucesso, nem erro - e sem timeout o fetch fica esperando pra sempre, o que
// trava o chat (usuario via so o "digitando" girando por minutos, sem erro
// nenhum no log). Isso nao tem relacao com o 503 (esse o Google responde
// rapido, so avisando que esta ocupado); aqui a conexao simplesmente nao
// volta. REQUEST_TIMEOUT_MS forca um erro apos esse tempo, pra cair no
// retry/mensagem de erro em vez de travar o app indefinidamente.
const REQUEST_TIMEOUT_MS = 20000;

const RETRYABLE_STATUS = new Set([429, 503]);
// AVISO DE INCERTEZA: nao sei prever por quanto tempo um pico de demanda do
// Google vai durar - confirmado em producao que 2 tentativas (~3.6s) nao
// foram suficientes em um dos testes. Aumentei para 4 tentativas com espera
// crescente (1.2s, 2.4s, 3.6s, 4.8s = ate ~12s de espera extra no total) -
// ainda pode nao ser suficiente em picos maiores, mas cobre mais casos sem
// deixar o usuario esperando tempo demais.
const MAX_RETRIES = 4;
const RETRY_DELAY_MS = 1200;

async function callGemini({ systemPrompt, history, userMessage }) {
  const contents = [
    ...trimHistory(history).map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    })),
    { role: 'user', parts: [{ text: userMessage }] },
  ];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: {
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // thinkingLevel so existe a partir da familia Gemini 3 (um modelo mais
      // antigo da erro com esse parametro) - so manda se o nome do modelo
      // configurado parecer ser Gemini 3+. Se no futuro voce trocar LLM_MODEL
      // pra algo mais antigo (ex. gemini-2.5-flash), isso evita quebrar.
      ...(/^gemini-([3-9]|\d{2,})/.test(MODEL)
        ? { thinkingConfig: { thinkingLevel: GEMINI_THINKING_LEVEL } }
        : {}),
    },
  });

  let lastErrText = '';
  let lastStatus = 0;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (networkErr) {
      // Timeout ou falha de rede (sem resposta nenhuma do Gemini): trata como
      // retentavel, igual ao 503, ate acabar as tentativas.
      lastStatus = 0;
      lastErrText = `sem resposta do Gemini em ${REQUEST_TIMEOUT_MS / 1000}s (${networkErr.name}: ${networkErr.message})`;
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      break;
    }

    if (res.ok) {
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    lastStatus = res.status;
    lastErrText = await res.text().catch(() => '');

    const canRetry = RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES;
    if (canRetry) {
      await sleep(RETRY_DELAY_MS * (attempt + 1));
      continue;
    }
    break;
  }

  if (lastStatus === 404) {
    const available = await listAvailableModels();
    if (available && available.length) {
      throw new Error(
        `Erro na API do Gemini (status ${lastStatus}): ${lastErrText} | ` +
        `MODELOS DISPONIVEIS AGORA PARA ESTA CHAVE (use um destes em LLM_MODEL no Render): ${available.join(', ')}`
      );
    }
  }
  throw new Error(`Erro na API do Gemini (status ${lastStatus}): ${lastErrText}`);
}

// Modo "mock": sem chave de API configurada, devolve uma resposta simulada,
// so para dar pra testar o fluxo inteiro (auth, limite diario, historico,
// retrieval) sem gastar nada e sem precisar de chave ainda.
async function callMock({ userMessage, contextUsed }) {
  const basedOnDocs = contextUsed && !contextUsed.includes('Nenhum trecho')
    ? ' (com base nos trechos encontrados na base de conhecimento)'
    : '';
  return `[RESPOSTA SIMULADA - configure LLM_API_KEY no .env para respostas reais]\n\nVoce perguntou: "${userMessage}"${basedOnDocs}. Esta e uma resposta de teste do modo mock, usada para validar o fluxo funcional do app sem chamar uma API paga.`;
}

async function getChatCompletion({ systemPrompt, history, userMessage, contextUsed }) {
  if (!API_KEY || API_KEY === 'coloque_sua_chave_aqui') {
    return callMock({ userMessage, contextUsed });
  }

  if (PROVIDER === 'gemini') {
    return callGemini({ systemPrompt, history, userMessage });
  }
  return callOpenAI({ systemPrompt, history, userMessage });
}

module.exports = { getChatCompletion, PROVIDER, MODEL };
