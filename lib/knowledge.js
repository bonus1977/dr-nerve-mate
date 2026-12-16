// Base de conhecimento / recuperacao (RAG) - versao simples por palavra-chave.
//
// Por que nao usei embeddings/vetores aqui: isso exigiria uma chamada extra de
// API (custo e latencia adicionais) so para o MVP funcional, e eu ainda nao
// tenho o conteudo real do protocolo para saber se compensa a complexidade.
// Esta versao le os arquivos .md da pasta /knowledge, quebra em trechos
// (paragrafos) e escolhe os trechos com mais palavras em comum com a
// pergunta do usuario. E funcional e sem custo, mas menos preciso que
// embeddings para perguntas com fraseado muito diferente do texto original.
// Quando voce mandar o conteudo real do protocolo, da para avaliar junto se
// vale migrar para busca por embeddings.

const fs = require('fs');
const path = require('path');

const KNOWLEDGE_DIR = path.join(__dirname, '..', 'knowledge');

function loadChunks() {
  const chunks = [];
  if (!fs.existsSync(KNOWLEDGE_DIR)) return chunks;

  const files = fs.readdirSync(KNOWLEDGE_DIR).filter((f) => f.endsWith('.md'));
  for (const file of files) {
    const text = fs.readFileSync(path.join(KNOWLEDGE_DIR, file), 'utf8');
    const paragraphs = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    paragraphs.forEach((p, i) => {
      chunks.push({ source: file, index: i, text: p });
    });
  }
  return chunks;
}

function tokenize(text) {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // remove acentos
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function scoreChunk(queryTokens, chunk) {
  const chunkTokens = tokenize(chunk.text);
  const chunkSet = new Set(chunkTokens);
  let score = 0;
  for (const t of queryTokens) {
    if (chunkSet.has(t)) score += 1;
  }
  return score;
}

// Retorna os N trechos mais relevantes para a pergunta.
function retrieve(query, topN = 4) {
  const chunks = loadChunks();
  if (chunks.length === 0) return [];

  const queryTokens = tokenize(query);
  const scored = chunks
    .map((c) => ({ ...c, score: scoreChunk(queryTokens, c) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, topN);
}

function buildContextBlock(query) {
  const results = retrieve(query);
  if (results.length === 0) {
    return '(Nenhum trecho da base de conhecimento encontrado para esta pergunta.)';
  }
  return results
    .map((r) => `[Fonte: ${r.source} #${r.index}]\n${r.text}`)
    .join('\n\n---\n\n');
}

module.exports = { retrieve, buildContextBlock };
