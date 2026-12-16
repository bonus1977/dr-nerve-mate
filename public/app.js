const emailScreen = document.getElementById('emailScreen');
const chatScreen = document.getElementById('chatScreen');
const emailInput = document.getElementById('emailInput');
const continueBtn = document.getElementById('continueBtn');
const emailMessage = document.getElementById('emailMessage');
const messagesEl = document.getElementById('messages');
const chatForm = document.getElementById('chatForm');
const messageInput = document.getElementById('messageInput');
const usageLabel = document.getElementById('usageLabel');

// Sem senha: a identidade do dispositivo vive num cookie que o servidor ja
// cuida de criar na primeira visita. O e-mail pedido abaixo nao e
// verificado de verdade (qualquer formato valido passa) - existe so para o
// app nao parecer livremente compartilhavel.
async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  const res = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function showTyping() {
  const div = document.createElement('div');
  div.className = 'msg typing';
  div.innerHTML = '<span class="typing-dots"><span></span><span></span><span></span></span>';
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function showEmailScreen() {
  emailScreen.classList.remove('hidden');
  chatScreen.classList.add('hidden');
}
function showChatScreen() {
  emailScreen.classList.add('hidden');
  chatScreen.classList.remove('hidden');
}

async function loadHistoryAndStatus() {
  const me = await api('/api/me');
  if (!me.ok || !me.data.hasEmail) {
    showEmailScreen();
    return;
  }

  showChatScreen();
  usageLabel.textContent = `${me.data.remainingToday}/${me.data.dailyLimit} messages left today`;

  const hist = await api('/api/history');
  if (hist.ok) {
    messagesEl.innerHTML = '';
    hist.data.messages.forEach((m) => addMessage(m.role, m.content));
  }
}

continueBtn.addEventListener('click', async () => {
  const value = emailInput.value.trim();
  if (!value) return;
  emailMessage.textContent = '';

  const res = await api('/api/claim-email', {
    method: 'POST',
    body: JSON.stringify({ email: value }),
  });

  if (!res.ok) {
    emailMessage.textContent = res.data.error === 'too_many_requests'
      ? 'Too many attempts. Please wait a few minutes and try again.'
      : 'Please enter a valid email address.';
    return;
  }

  await loadHistoryAndStatus();
});

const submitBtn = chatForm.querySelector('button[type="submit"]');

chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;
  messageInput.value = '';
  addMessage('user', text);

  submitBtn.disabled = true;
  const typingEl = showTyping();

  const res = await api('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ message: text }),
  });

  typingEl.remove();
  submitBtn.disabled = false;

  if (!res.ok) {
    if (res.data.error === 'daily_limit_reached') {
      addMessage('system', `You've reached today's message limit (${res.data.dailyLimit}). Please come back tomorrow.`);
    } else if (res.data.error === 'too_many_requests') {
      addMessage('system', "You're sending messages too fast. Please slow down a bit.");
    } else if (res.data.error === 'message_too_long') {
      addMessage('system', `That message is too long (max ${res.data.maxLength} characters).`);
    } else {
      addMessage('system', 'Sorry, something went wrong answering that. Please try again.');
    }
    return;
  }

  addMessage('assistant', res.data.reply);
  usageLabel.textContent = `${res.data.remainingToday} messages left today`;
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    messageInput.value = chip.dataset.prompt;
    chatForm.requestSubmit();
  });
});

// --- Instalacao do PWA ---
const installBanner = document.getElementById('installBanner');
const installText = document.getElementById('installText');
const installBtn = document.getElementById('installBtn');
const dismissInstallBtn = document.getElementById('dismissInstallBtn');

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIos() {
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}

let deferredInstallPrompt = null;

if (!isStandalone() && !sessionStorage.getItem('installBannerDismissed')) {
  if (isIos()) {
    // iOS/Safari nao tem prompt automatico de instalacao - so da pra orientar.
    installText.textContent = 'To install: tap Share, then "Add to Home Screen".';
    installBanner.classList.remove('hidden');
  } else {
    // Android/Chrome: espera o navegador avisar que pode instalar.
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn.classList.remove('hidden');
      installBanner.classList.remove('hidden');
    });
  }
}

installBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBanner.classList.add('hidden');
});

dismissInstallBtn.addEventListener('click', () => {
  installBanner.classList.add('hidden');
  sessionStorage.setItem('installBannerDismissed', '1');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker nao registrado:', err);
    });
  });
}

loadHistoryAndStatus();
