'use strict';
// Keeps the SQLite database safe on hosts whose disk is wiped on restart (Render free tier).
// When a bucket is configured:
//   * on start, if there is no local database, the latest snapshot is downloaded and restored;
//   * while running, a snapshot is uploaded a few seconds after any change, and on shutdown.
// Snapshots are encrypted with a key derived from MASTER_KEY before they leave the server.
const crypto = require('crypto'), fs = require('fs'), path = require('path'), store = require('./storage');

function masterHex(D) {
  if (process.env.MASTER_KEY) return process.env.MASTER_KEY;
  try { return JSON.parse(fs.readFileSync(path.join(D, '.keys'))).master || null; } catch { return null; }
}
const keyFor = D => { const m = masterHex(D); if (!m) throw new Error('MASTER_KEY is not available to encrypt/decrypt the database snapshot'); return crypto.createHash('sha256').update('sentinel-db-snapshot:' + m).digest(); };
function seal(buf, D) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyFor(D), iv), enc = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([Buffer.from('SDB1'), iv, c.getAuthTag(), enc]); }
function unseal(raw, D) { if (raw.subarray(0, 4).toString() !== 'SDB1') throw new Error('not a Sentinel snapshot'); const d = crypto.createDecipheriv('aes-256-gcm', keyFor(D), raw.subarray(4, 16)); d.setAuthTag(raw.subarray(16, 32)); return Buffer.concat([d.update(raw.subarray(32)), d.final()]); }

async function restore(D) {
  if (!store.enabled) return 'disabled';
  const dbFile = path.join(D, 'sentinel.db');
  if (fs.existsSync(dbFile)) return 'local-exists';
  const raw = await store.getRaw('db/latest.enc'); // throws on network/credential errors: we must NOT mistake those for "no data"
  if (!raw) return 'no-snapshot';
  let plain;
  try { plain = unseal(raw, D); }
  catch { throw new Error('A database snapshot exists in your bucket but cannot be decrypted. MASTER_KEY is probably different from the one used before. Refusing to start so your data is not overwritten. Put the original MASTER_KEY back.'); }
  fs.mkdirSync(D, { recursive: true });
  fs.writeFileSync(dbFile, plain);
  return 'restored';
}

function attach(db, D) {
  if (!store.enabled) return { flush: async () => {}, enabled: false };
  let last = null, busy = false, lastHour = null, lastOk = null;
  const changes = () => db.prepare('SELECT total_changes() c').get().c;
  async function snapshot() {
    const tmp = path.join(D, 'snapshot-upload.db');
    fs.rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const sealed = seal(fs.readFileSync(tmp), D); fs.rmSync(tmp, { force: true });
    await store.putRaw('db/latest.enc', sealed);
    const h = new Date().getUTCHours() + ':' + new Date().getUTCDate();
    if (h !== lastHour) { await store.putRaw('db/h-' + String(new Date().getUTCHours()).padStart(2, '0') + '.enc', sealed); lastHour = h; } // rolling 24 hourly copies
    lastOk = Date.now();
  }
  async function tick(force) {
    if (busy) return; busy = true;
    try { const c = changes(); if (force || c !== last) { await snapshot(); last = c; } }
    catch (e) { console.error('[db-sync] snapshot failed (will retry): ' + e.message); }
    busy = false;
  }
  const timer = setInterval(() => tick(false), 3000); timer.unref();
  const flush = async () => { while (busy) await new Promise(r => setTimeout(r, 100)); await tick(true); };
  let closing = false;
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { if (closing) return; closing = true; try { await flush(); console.log('[db-sync] final snapshot saved'); } catch {} process.exit(0); });
  return { flush, enabled: true, status: () => ({ lastOk }) };
}
module.exports = { restore, attach, seal, unseal };
