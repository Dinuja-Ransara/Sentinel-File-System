// Usage: node scripts/backup.js   (safe while the server is running)
try{require('dotenv').config()}catch{}
if(require('../storage').enabled){console.log('Your files and an encrypted copy of the database are already stored in your S3 bucket (db/latest.enc plus 24 hourly copies db/h-00.enc ... h-23.enc). Use your bucket provider for versioning or extra copies. Keep MASTER_KEY safe: nothing can be decrypted without it.');process.exit(0)}
const {DatabaseSync}=require('node:sqlite'),{execFileSync}=require('child_process'),fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..'),D=process.env.DATA_DIR||path.join(root,'data'),B=path.join(root,'backups');fs.mkdirSync(B,{recursive:true});
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),snap=path.join(D,`snapshot-${stamp}.db`);
const db=new DatabaseSync(path.join(D,'sentinel.db'));db.exec(`VACUUM INTO '${snap.replace(/'/g,"''")}'`);db.close();
const out=path.join(B,`sentinel-${stamp}.tar.gz`);
execFileSync('tar',['-czf',out,'-C',D,'files',path.basename(snap)]);fs.rmSync(snap);
fs.readdirSync(B).filter(f=>f.endsWith('.tar.gz')).sort().slice(0,-14).forEach(f=>fs.rmSync(path.join(B,f)));
console.log('Backup written:',out,'\nNOTE: also keep your .env / MASTER_KEY backed up separately and offline.');
