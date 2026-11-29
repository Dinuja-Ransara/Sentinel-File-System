'use strict';
// Where uploaded (already encrypted) files live.
//  - Default: the local disk (DATA_DIR/files).
//  - If the S3_* variables are set: any S3-compatible bucket (Cloudflare R2, Backblaze B2, Supabase, AWS S3, MinIO...).
//    Use a bucket on hosts whose disk is wiped on restart (like Render's free tier).
const fs = require('fs'), path = require('path'), { pipeline } = require('stream/promises');
const e = process.env;
const enabled = !!(e.S3_BUCKET && e.S3_ENDPOINT && e.S3_ACCESS_KEY_ID && e.S3_SECRET_ACCESS_KEY);
const FD = path.join(e.DATA_DIR || path.join(__dirname, 'data'), 'files');
if (!enabled) fs.mkdirSync(FD, { recursive: true });

let c = null, sdk = null;
function client() {
  if (c) return c;
  sdk = { ...require('@aws-sdk/client-s3'), ...require('@aws-sdk/lib-storage') };
  c = new sdk.S3Client({
    region: e.S3_REGION || 'auto', endpoint: e.S3_ENDPOINT, forcePathStyle: true,
    credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
    // some S3-compatible providers reject the newer default checksum headers
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return c;
}
const Bucket = e.S3_BUCKET;
const missing = err => err && (err.name === 'NoSuchKey' || err.name === 'NotFound' || err.Code === 'NoSuchKey' || (err.$metadata && err.$metadata.httpStatusCode === 404));
const toBuf = async s => { const a = []; for await (const x of s) a.push(Buffer.from(x)); return Buffer.concat(a); };

// ---- encrypted uploads ----
async function write(id, readable) {
  if (!enabled) return pipeline(readable, fs.createWriteStream(path.join(FD, id)));
  client();
  const u = new sdk.Upload({ client: c, params: { Bucket, Key: 'files/' + id, Body: readable, ContentType: 'application/octet-stream' }, queueSize: 2, partSize: 8 * 1024 * 1024, leavePartsOnError: false });
  try { await u.done(); } catch (err) { try { await u.abort(); } catch {} throw err; }
}
async function read(id) {
  if (!enabled) { const p = path.join(FD, id); await fs.promises.access(p); return fs.createReadStream(p); }
  return (await client().send(new sdk.GetObjectCommand({ Bucket, Key: 'files/' + id }))).Body;
}
const readBuffer = async id => toBuf(await read(id));
async function remove(id) {
  try { if (!enabled) await fs.promises.rm(path.join(FD, id), { force: true }); else await client().send(new sdk.DeleteObjectCommand({ Bucket, Key: 'files/' + id })); }
  catch (err) { console.error('[storage] could not delete', id, err.message); }
}

// ---- small raw objects (database snapshots) ----
async function putRaw(key, buf) { await client().send(new sdk.PutObjectCommand({ Bucket, Key: key, Body: buf, ContentType: 'application/octet-stream' })); }
async function getRaw(key) { // null only when the object truly does not exist; any other error is thrown
  try { return await toBuf((await client().send(new sdk.GetObjectCommand({ Bucket, Key: key }))).Body); }
  catch (err) { if (missing(err)) return null; throw err; }
}
async function check() { // used at startup to make sure the bucket settings work
  if (!enabled) return 'local disk (' + FD + ')';
  await putRaw('sentinel-check.txt', Buffer.from(new Date().toISOString()));
  await getRaw('sentinel-check.txt');
  return 'bucket "' + Bucket + '" at ' + e.S3_ENDPOINT;
}
module.exports = { enabled, write, read, readBuffer, remove, putRaw, getRaw, check };
