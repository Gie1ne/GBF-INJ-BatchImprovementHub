import { put, list } from '@vercel/blob';

const WORKSPACE_BLOB_PATH = 'gbf-ttc/batch36-37-hub-state.json';
const USERS_BLOB_PATH = 'gbf-ttc/users.json';

async function readBlob(pathname) {
  const { blobs } = await list({ prefix: pathname, limit: 1 });
  if (!blobs || blobs.length === 0) return null;

  // Try authenticated private fetch first, then public URL fetch
  let response = await fetch(blobs[0].url, {
    headers: {
      Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`,
    },
  });
  if (!response.ok) {
    response = await fetch(blobs[0].url);
  }
  if (!response.ok) return null;
  return await response.json();
}

async function writeBlob(pathname, jsonString) {
  try {
    return await put(pathname, jsonString, {
      access: 'private',
      addRandomSuffix: false,
      contentType: 'application/json',
    });
  } catch (err) {
    // Auto-fallback if the Vercel Blob store was created as Public
    if (String(err.message || '').toLowerCase().includes('public')) {
      return await put(pathname, jsonString, {
        access: 'public',
        addRandomSuffix: false,
        contentType: 'application/json',
      });
    }
    throw err;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const target = req.query?.target === 'users' ? USERS_BLOB_PATH : WORKSPACE_BLOB_PATH;

  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return res.status(500).json({ error: 'Missing BLOB_READ_WRITE_TOKEN. Connect batchImprovment_Database in Vercel Storage and Redeploy.' });
    }

    if (req.method === 'GET') {
      const data = await readBlob(target);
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

      if (target === USERS_BLOB_PATH) {
        if (!Array.isArray(payload.users)) {
          return res.status(400).json({ error: 'Invalid users list' });
        }
        const userRecord = {
          users: payload.users,
          updatedAt: payload.updatedAt || Date.now(),
        };
        const blob = await writeBlob(USERS_BLOB_PATH, JSON.stringify(userRecord));
        return res.status(200).json({ ok: true, pathname: blob.pathname, updatedAt: userRecord.updatedAt });
      }

      if (!payload.students || !payload.posts) {
        return res.status(400).json({ error: 'Invalid workspace payload' });
      }

      const record = {
        ...payload,
        updatedAt: payload.updatedAt || Date.now(),
      };

      const blob = await writeBlob(WORKSPACE_BLOB_PATH, JSON.stringify(record));
      return res.status(200).json({
        ok: true,
        pathname: blob.pathname,
        updatedAt: record.updatedAt,
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Vercel Blob Sync Error:', err);
    return res.status(500).json({ error: err.message || 'Blob sync failed' });
  }
}
