// Runs before the server starts (see "start" in package.json).
// With a bucket configured: restores the database if the local disk was wiped. Otherwise does nothing.
const path = require('path');
try { require('dotenv').config(); } catch {}
const D = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
require('../dbsync').restore(D).then(r => {
  if (r === 'restored') console.log('[db-sync] Restored your database from the bucket.');
  else if (r === 'no-snapshot') console.log('[db-sync] No snapshot in the bucket yet: starting with a fresh database.');
  else if (r === 'local-exists') console.log('[db-sync] Local database found: using it.');
  process.exit(0);
}).catch(err => { console.error('[db-sync] STARTUP BLOCKED: ' + err.message); process.exit(1); });
