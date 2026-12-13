import { neon } from '@neondatabase/serverless';

const WORKSPACE_KEY = 'workspace';
const USERS_KEY = 'users';

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
let tableReady;

async function ensureTable() {
  if (!tableReady) {
    tableReady = sql`
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
  }
  await tableReady;
}

async function readState(key) {
  await ensureTable();
  const rows = await sql`
    SELECT data
    FROM app_state
    WHERE key = ${key}
    LIMIT 1
  `;
  return rows[0]?.data ?? null;
}

async function writeState(key, data) {
  await ensureTable();
  await sql`
    INSERT INTO app_state (key, data, updated_at)
    VALUES (${key}, ${JSON.stringify(data)}::jsonb, NOW())
    ON CONFLICT (key)
    DO UPDATE SET
      data = EXCLUDED.data,
      updated_at = NOW()
  `;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const isUsers = req.query?.target === 'users';
  const key = isUsers ? USERS_KEY : WORKSPACE_KEY;

  try {
    if (!sql) {
      return res.status(500).json({ error: 'Missing DATABASE_URL' });
    }

    if (req.method === 'GET') {
      const data = await readState(key);
      if (!data) {
        return res.status(200).json({ empty: true, data: null });
      }
      return res.status(200).json({ empty: false, data });
    }

    if (req.method === 'POST') {
      const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (!payload) {
        return res.status(400).json({ error: 'Invalid payload' });
      }

      if (isUsers) {
        if (!Array.isArray(payload.users)) {
          return res.status(400).json({ error: 'Invalid users list' });
        }
        const userRecord = {
          users: payload.users,
          updatedAt: payload.updatedAt || Date.now(),
        };
        await writeState(key, userRecord);
        return res.status(200).json({ ok: true, updatedAt: userRecord.updatedAt });
      }

      if (!payload.students || !payload.posts) {
        return res.status(400).json({ error: 'Invalid workspace payload' });
      }

      const record = {
        ...payload,
        updatedAt: payload.updatedAt || Date.now(),
      };
      await writeState(key, record);
      return res.status(200).json({ ok: true, updatedAt: record.updatedAt });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Neon Sync Error:', err);
    return res.status(500).json({ error: err.message || 'Neon sync failed' });
  }
}
