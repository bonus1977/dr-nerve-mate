// Camada de banco de dados via libSQL (local em dev, Turso em producao -
// ver README). Sem conceito de "compra": o acesso ja foi concedido antes,
// na pagina de entrega do funil. Aqui so guardamos historico e uso diario
// por dispositivo (identificado por um cookie anonimo, sem e-mail).

const path = require('path');
const { createClient } = require('@libsql/client');

const url = process.env.TURSO_DATABASE_URL || `file:${path.join(__dirname, '..', 'data', 'app.db')}`;
const authToken = process.env.TURSO_AUTH_TOKEN;

const client = createClient(authToken ? { url, authToken } : { url });

async function init() {
  await client.batch([
    `CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY,
      email TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS usage_counters (
      device_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (device_id, day)
    )`,
  ], 'write');

  // Migracao leve para quem ja tinha o banco criado antes da coluna "email"
  // existir (versao anterior deste app). Ignora o erro se a coluna ja existe.
  try {
    await client.execute('ALTER TABLE devices ADD COLUMN email TEXT');
  } catch (err) {
    if (!/duplicate column/i.test(err.message)) throw err;
  }
}

async function run(sql, args = []) {
  return client.execute({ sql, args });
}

async function get(sql, args = []) {
  const res = await client.execute({ sql, args });
  return res.rows[0] || null;
}

async function all(sql, args = []) {
  const res = await client.execute({ sql, args });
  return res.rows;
}

module.exports = { client, init, run, get, all };
