// Service worker minimo - existe principalmente para o navegador considerar
// o app "instalavel" (requisito tecnico do Android/Chrome para o PWA virar
// um app de verdade na tela de inicio). Nao tenta funcionar offline de
// verdade, porque o chat depende do servidor (LLM) para responder.

const CACHE_NAME = 'dr-nerve-mate-shell-v1';
const SHELL_FILES = ['/', '/style.css', '/app.js', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
    )),
  );
  self.clients.claim();
});

// So serve do cache o "esqueleto" da pagina (HTML/CSS/JS estaticos);
// chamadas de API (/api/...) sempre vao direto para a rede.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request)),
  );
});
