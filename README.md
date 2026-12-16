# Dr. Nerve Mate — app de entrega (sem compra real embutida)

Esta versão reflete como o app realmente vai ser entregue: **não há
cobrança nem checkout dentro do app**. O app é o próprio upsell 2 do funil
do Nerve Reset Protocol — quem chega até ele já pagou numa etapa anterior.
A página de entrega (igual às outras páginas de obrigado do funil) é que
vai conter o link para instalar o app.

**Como a identidade funciona agora**: na primeira visita, o servidor gera um
ID aleatório e grava num cookie de longa duração (5 anos) — isso guarda o
histórico de conversa e o limite diário de mensagens daquele aparelho. Antes
de liberar o chat, o app pede um e-mail (tela "Enter the email you used for
your purchase to continue"). **Isso não verifica nada de verdade** — qualquer
e-mail com formato válido passa, não é conferido contra nenhuma lista de
compradores. Existe só para dar a sensação de que o app está ligado à
compra e não é livremente compartilhável, como você pediu.

**Limitação conhecida, de propósito**: como o e-mail não é verificado de
verdade, qualquer pessoa com o link de instalação consegue usar o app
digitando qualquer e-mail. Isso é consistente com o resto da sua entrega
digital (quem tem o link do PDF também consegue baixar), só não dá pra
bloquear uma pessoa específica depois. Se no futuro você quiser conferência
de verdade (ex.: e-mail precisa bater com o da compra), dá pra ligar isso ao
webhook da plataforma de pagamento quando ela for decidida — hoje a tela só
cumpre o papel psicológico que você pediu.

## Instalável de verdade (PWA)

Agora o app tem manifest e service worker, então dá para "Adicionar à tela
de início" de verdade:
- **Android/Chrome**: aparece um botão de instalar automaticamente.
- **iOS/Safari**: não existe prompt automático (limitação do próprio
  Safari) — o app mostra instruções ("toque em Compartilhar, depois
  Adicionar à Tela de Início").

Os ícones em `public/icons/` são placeholders (quadrado verde com "N") —
troque pelos ícones reais da identidade visual do Dr. Nerve Mate antes de
lançar.

## Como rodar localmente

```bash
npm install
cp .env.example .env
node server.js
```

Acesse http://localhost:3000 — já abre direto no chat, sem login.

## Deploy (Render + Turso — planos gratuitos)

1. **Turso** (turso.tech): crie um banco gratuito, pegue a `DATABASE_URL` e
   gere um `AUTH_TOKEN`. Não tenho certeza dos limites atuais do plano
   gratuito — confira no site deles.
2. **GitHub**: suba os arquivos desta pasta num repositório (exceto
   `node_modules`, `.env` e `data/app.db*`).
3. **Render** (render.com): New > Web Service, conecte o repositório.
   - Build Command: `npm install`
   - Start Command: `node server.js`
   - Instance Type: Free
4. Environment Variables:
   - `NODE_ENV=production`
   - `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN`
   - `LLM_API_KEY` (opcional por enquanto — roda em modo mock sem ela)
5. Deploy. Pegue o link público e coloque na página de entrega do upsell 2
   (o mesmo link que vai para o botão "instalar"/"abrir o app").

O plano gratuito do Render ainda "dorme" sem uso (primeira requisição
demora uns 30s para acordar) — isso é só velocidade, os dados ficam
salvos no Turso de qualquer forma.

## Ligando a uma LLM real

```
LLM_PROVIDER=openai        # ou "gemini"
LLM_API_KEY=sua_chave_aqui
LLM_MODEL=gpt-4o-mini
```

Não tenho certeza de que os endpoints usados em `lib/llm.js` são os formatos
mais atuais das APIs da OpenAI e do Gemini — confira a documentação oficial
antes de usar com tráfego real.

## Estrutura do projeto

```
server.js              # rotas da API + middleware de identidade por dispositivo
lib/db.js               # libSQL (local em dev, Turso em produção)
lib/identity.js         # gera/garante o ID de dispositivo (sem e-mail/senha)
lib/usage.js             # limite diário de mensagens
lib/knowledge.js         # busca por palavra-chave em /knowledge (RAG simples)
lib/systemPrompt.js      # prompt de sistema com os guardrails de segurança
lib/llm.js                # cliente plugável de LLM (OpenAI/Gemini) + controles de custo + modo mock
knowledge/*.md            # conteúdo da base de conhecimento (hoje: placeholders)
public/                   # frontend (chat) + manifest.json + sw.js + ícones (PWA)
```

## O que ainda falta

1. **Conteúdo real** do protocolo e do material educativo (`/knowledge`).
2. **Ícones de verdade** em `public/icons/` (hoje são placeholders).
3. **Revisão jurídica de privacidade/dados de saúde** — ainda precisa de
   orientação jurídica real antes do lançamento.
4. **Qualidade da busca na base de conhecimento**: hoje é por palavra-chave
   (sem custo extra). Com o conteúdo real em mãos, dá para avaliar se vale
   migrar para busca por embeddings.
5. **Se um dia você quiser controle de acesso mais forte** (ex.: por já ter
   tido abuso do link), dá para adicionar um código de acesso simples sem
   precisar reconstruir a identidade por dispositivo que já existe.
