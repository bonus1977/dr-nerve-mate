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
// AVISO DE INCERTEZA: o Google vem descontinuando modelos do Gemini com
// frequencia alta. Confirmado em producao: gemini-1.5-flash parou de
// funcionar (16/12/2026), depois gemini-2.0-flash tambem parou de
// funcionar no mesmo dia, com a propria resposta de erro da API do
// Google recomendando gemini-3.0-flash. Usando esse agora, mas isso
// pode mudar de novo sem aviso. Sempre que der erro 404 "model not
// found", a mensagem de erro do Google normalmente ja diz qual modelo
// usar - e o jeito mais rapido de corrigir e so trocar a env var
// LLM_MODEL no Render (nao precisa mexer no codigo).
const MODEL = process.env.LLM_MODEL || (PROVIDER === 'gemini' ? 'gemini-3.0-flash' : 'gpt-4o-mini');

// Controles de custo: limita o tamanho da resposta e quantas mensagens do
// historico sao reenviadas a cada chamada (historico inteiro = custo
// crescente a cada mensagem). Ajuste pelo .env conforme o orcamento.
const MAX_OUTPUT_TOKENS = parseInt(process.env.LLM_MAX_OUTPUT_TOKENS || '400', 10);
const MAX_HISTORY_MESSAGES = parseInt(process.env.LLM_MAX_HISTORY_MESSAGES || '12', 10);

function trimHistory(history) {
  return history.slice(-MAX_HISTORY_MESSAGES);
}

async function callOpenAI({ systemPrompt, history, userMessage }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...trimHistory(history).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: userMessage },
  ];

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages,
      temperature: 0.4,
      max_tokens: MAX_OUTPUT_TOKENS,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Erro na API da OpenAI (status ${res.status}): ${errText}`);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content ?? '';
}

async function callGemini({ systemPrompt, history, userMessage }) {
  const contents = [
    ...trimHistory(history).map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    })),
    { role: 'user', parts: [{ text: userMessage }] },
  ];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Erro na API do Gemini (status ${res.status}): ${errText}`);
  }

  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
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
