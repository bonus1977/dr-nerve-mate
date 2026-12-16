// Identidade por dispositivo/instalacao. Continua sem senha e sem checar se
// a pessoa realmente comprou (isso ja aconteceu antes, no funil) - mas
// agora pede um e-mail (qualquer um, sem confirmar que existe ou que foi o
// usado na compra) antes de liberar o chat. Isso e proposital: serve so
// para dar a sensacao de que o app nao e livremente compartilhavel, nao e
// uma trava de seguranca de verdade. Nao faz sentido tratar isso como dado
// sensivel de verificacao - e so um texto que a pessoa digitou.

const crypto = require('crypto');
const db = require('./db');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmailFormat(email) {
  return typeof email === 'string' && EMAIL_REGEX.test(email.trim());
}

async function ensureDevice(deviceId) {
  const nowIso = new Date().toISOString();
  await db.run(
    'INSERT INTO devices (device_id, created_at) VALUES (?, ?) ON CONFLICT(device_id) DO NOTHING',
    [deviceId, nowIso],
  );
}

async function getDeviceEmail(deviceId) {
  const row = await db.get('SELECT email FROM devices WHERE device_id = ?', [deviceId]);
  return row ? row.email : null;
}

async function setDeviceEmail(deviceId, email) {
  await db.run('UPDATE devices SET email = ? WHERE device_id = ?', [email.trim().toLowerCase(), deviceId]);
}

function newDeviceId() {
  return crypto.randomBytes(24).toString('hex');
}

module.exports = {
  ensureDevice,
  getDeviceEmail,
  setDeviceEmail,
  isValidEmailFormat,
  newDeviceId,
};
