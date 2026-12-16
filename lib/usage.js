// Limite diario de mensagens por dispositivo/instalacao (protege contra custo de LLM alto).

const db = require('./db');

const DAILY_LIMIT = parseInt(process.env.DAILY_MESSAGE_LIMIT || '100', 10);

function todayKey() {
  return new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
}

async function getUsage(deviceId) {
  const day = todayKey();
  const row = await db.get('SELECT count FROM usage_counters WHERE device_id = ? AND day = ?', [deviceId, day]);
  return row ? row.count : 0;
}

async function remaining(deviceId) {
  return Math.max(0, DAILY_LIMIT - (await getUsage(deviceId)));
}

async function canSendMessage(deviceId) {
  return (await getUsage(deviceId)) < DAILY_LIMIT;
}

async function recordMessage(deviceId) {
  const day = todayKey();
  await db.run(`
    INSERT INTO usage_counters (device_id, day, count)
    VALUES (?, ?, 1)
    ON CONFLICT(device_id, day) DO UPDATE SET count = count + 1
  `, [deviceId, day]);
}

module.exports = { DAILY_LIMIT, getUsage, remaining, canSendMessage, recordMessage };
