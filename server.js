require('dotenv').config();
const express=require('express'),helmet=require('helmet'),rl=require('express-rate-limit'),cookie=require('cookie-parser'),multer=require('multer'),
bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),{DatabaseSync}=require('node:sqlite'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const {FORMATS,convert}=require('./converters'),store=require('./storage'),dbsync=require('./dbsync');
const prod=process.env.NODE_ENV==='production',D=process.env.DATA_DIR||path.join(__dirname,'data'),FD=path.join(D,'files'),TMP=path.join(D,'tmp');
[D,FD,TMP].forEach(p=>fs.mkdirSync(p,{recursive:true}));
// keys: env in prod, auto-generated file in dev
const kf=path.join(D,'.keys');let K={};try{K=JSON.parse(fs.readFileSync(kf))}catch{}
if(!K.jwt||!K.master){K={jwt:crypto.randomBytes(48).toString('hex'),master:crypto.randomBytes(32).toString('hex')};if(!prod)fs.writeFileSync(kf,JSON.stringify(K),{mode:0o600})}
const JWT=process.env.JWT_SECRET||K.jwt,MASTER=Buffer.from(process.env.MASTER_KEY||K.master,'hex');
if(prod&&(!process.env.JWT_SECRET||!process.env.MASTER_KEY))throw new Error('Set JWT_SECRET and MASTER_KEY in production');
if(MASTER.length!==32)throw new Error('MASTER_KEY must be 64 hex chars');
const GB=1024**3,MB=1024**2;
const BILLING=false; // v2: flip when paid plans + a payment provider ship
const PLANS={
free:{name:'Starter',price:0,quota:5*GB,maxFile:100*MB,links:10,maxHours:168,fit:'Documents, scans and school or side projects.',features:['5 GB encrypted storage','Files up to 100 MB','10 active share links','Links last up to 7 days','Password-protected links','Download limits','Share with specific people by email','Free file converter']},
plus:{name:'Plus',price:4.99,yearly:49,quota:200*GB,maxFile:1*GB,links:100,maxHours:720,fit:'Freelancers and families: photo libraries, design and work files.',features:['200 GB encrypted storage','Files up to 1 GB','100 active share links','Links last up to 30 days','Everything in Starter']},
pro:{name:'Pro',price:9.99,yearly:99,quota:1024*GB,maxFile:2*GB,links:1000,maxHours:8760,fit:'Studios and small teams: video, large archives and client delivery.',features:['1 TB encrypted storage','Files up to 2 GB','1,000 active share links','Links last up to 1 year','Everything in Plus','Priority support']}};
// If a bucket is configured and this server has no database (fresh/wiped disk), restore it first. Never start empty over saved data.
if(store.enabled&&!fs.existsSync(path.join(D,'sentinel.db'))){const r=require('child_process').spawnSync(process.execPath,[path.join(__dirname,'scripts','restore.js')],{stdio:'inherit',env:process.env});if(r.status!==0){console.error('Refusing to start (see the message above).');process.exit(1)}}
const db=new DatabaseSync(path.join(D,'sentinel.db'));db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;');
db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT,hash TEXT NOT NULL,plan TEXT DEFAULT 'free',stripe_customer TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT,size INTEGER,mime TEXT,iv TEXT,tag TEXT,wkey TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,user_id TEXT NOT NULL,token_hash TEXT UNIQUE,pw_hash TEXT,expires INTEGER,max_dl INTEGER,dl INTEGER DEFAULT 0,revoked INTEGER DEFAULT 0,created INTEGER);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT,action TEXT,detail TEXT,ip TEXT,ts INTEGER);`);
try{db.exec('ALTER TABLE users ADD COLUMN tv INTEGER DEFAULT 0')}catch{}
for(const c of['starred INTEGER DEFAULT 0','trashed INTEGER'])try{db.exec('ALTER TABLE files ADD COLUMN '+c)}catch{}
try{db.exec('ALTER TABLE users ADD COLUMN google INTEGER DEFAULT 0')}catch{}
try{db.exec('ALTER TABLE users ADD COLUMN pwset INTEGER DEFAULT 1');db.exec('UPDATE users SET pwset=0 WHERE google=1')}catch{} // one-time: Google-created accounts have no password yet
try{db.exec('ALTER TABLE audit ADD COLUMN actor TEXT')}catch{}
try{db.exec('ALTER TABLE links ADD COLUMN restricted INTEGER DEFAULT 0')}catch{}
try{db.exec('ALTER TABLE links ADD COLUMN token_enc TEXT')}catch{}
db.exec(`CREATE TABLE IF NOT EXISTS link_emails(link_id TEXT NOT NULL,email TEXT NOT NULL,PRIMARY KEY(link_id,email));
CREATE TABLE IF NOT EXISTS otps(id TEXT PRIMARY KEY,link_id TEXT,email TEXT,code_hash TEXT,expires INTEGER,tries INTEGER DEFAULT 0,created INTEGER);
CREATE TABLE IF NOT EXISTS waitlist(user_id TEXT,plan TEXT,ts INTEGER,PRIMARY KEY(user_id,plan));
CREATE TABLE IF NOT EXISTS resets(user_id TEXT,code_hash TEXT,expires INTEGER,tries INTEGER DEFAULT 0,created INTEGER);`);
if(!BILLING)db.exec("UPDATE users SET plan='free' WHERE plan!='free'"); // reset any leftover demo/test plans
const uid=()=>crypto.randomUUID(),now=()=>Date.now(),sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const log=(u,a,d,req,actor)=>{if(actor===undefined){const x=db.prepare('SELECT name,email FROM users WHERE id=?').get(u);actor=x?(x.name||x.email):''}db.prepare('INSERT INTO audit(user_id,action,detail,ip,ts,actor) VALUES(?,?,?,?,?,?)').run(u,a,d||'',req?.ip||'',now(),actor)};
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const baseUrl=req=>(process.env.APP_URL||process.env.RENDER_EXTERNAL_URL||`${req.protocol}://${req.get('host')}`).replace(/\/+$/,'');
// ---- email (HTTPS APIs only: Render's free tier blocks SMTP ports) ----
const MAILP=()=>{const p=process.env.MAIL_PROVIDER||(process.env.BREVO_API_KEY?'brevo':process.env.RESEND_API_KEY?'resend':(!prod?'console':''));return p==='console'&&prod?'':p};
const mailOn=()=>{const p=MAILP();return p==='console'||(p==='brevo'&&!!process.env.BREVO_API_KEY&&!!process.env.MAIL_FROM)||(p==='resend'&&!!process.env.RESEND_API_KEY&&!!process.env.MAIL_FROM)};
async function sendMail(to,subject,html,text){const p=MAILP();try{
 if(p==='console'){console.log(`\n[mail] to: ${to}\n[mail] subject: ${subject}\n[mail] ${text}\n`);return true}
 const m=/^(.*)<(.+)>$/.exec(process.env.MAIL_FROM||''),from=m?{name:m[1].trim()||'Sentinel',email:m[2].trim()}:{name:'Sentinel',email:(process.env.MAIL_FROM||'').trim()};
 if(p==='brevo'){const r=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':process.env.BREVO_API_KEY,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({sender:from,to:[{email:to}],subject,htmlContent:html,textContent:text})});if(!r.ok)console.error('mail failed',r.status,(await r.text()).slice(0,200));return r.ok}
 if(p==='resend'){const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'content-type':'application/json'},body:JSON.stringify({from:`${from.name} <${from.email}>`,to:[to],subject,html,text})});if(!r.ok)console.error('mail failed',r.status,(await r.text()).slice(0,200));return r.ok}
}catch(e){console.error('mail error',e.message)}return false}
const wrapMail=b=>`<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:480px;margin:auto;color:#1b2a22">${b}<p style="color:#8a948e;font-size:12px;margin-top:28px">Sent by Sentinel, secure file sharing.</p></div>`;
const inviteMail=(u,to,fileName,url,msg)=>{const who=u.name||u.email;return sendMail(to,`${who} shared a file with you`,wrapMail(`<h2 style="color:#006838;margin:0 0 8px">${esc(who)} shared a file with you</h2><p style="font-size:16px;margin:0 0 14px"><b>${esc(fileName)}</b></p>${msg?`<p style="background:#f1f8f3;padding:12px 14px;border-radius:10px">${esc(msg)}</p>`:''}<p><a href="${esc(url)}" style="background:#009444;color:#fff;padding:12px 24px;border-radius:99px;text-decoration:none;font-weight:600;display:inline-block">Open file</a></p><p style="color:#5d6b63;font-size:13px">For your security you will confirm this email address with a one-time code before downloading. If you were not expecting this, you can ignore it.</p>`),`${who} shared "${fileName}" with you.\n${msg?msg+'\n':''}Open: ${url}\nYou will confirm your email with a one-time code before downloading.`)};
const BLOCK=/\.(exe|bat|cmd|com|scr|msi|vbs|js|jar|ps1|sh|dll|apk)$/i;
// AES-256-GCM: per-file random key, wrapped by master key
const wrap=k=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',MASTER,iv),e=Buffer.concat([c.update(k),c.final()]);return Buffer.concat([iv,c.getAuthTag(),e]).toString('base64')};
const unwrap=s=>{const b=Buffer.from(s,'base64'),d=crypto.createDecipheriv('aes-256-gcm',MASTER,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()])};
async function sendFile(f,res){try{const k=unwrap(f.wkey),d=crypto.createDecipheriv('aes-256-gcm',k,Buffer.from(f.iv,'hex'));d.setAuthTag(Buffer.from(f.tag,'hex'));
 const s=await store.read(f.id);
 res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);res.setHeader('X-Content-Type-Options','nosniff');
 s.on('error',()=>res.destroy());d.on('error',()=>res.destroy());s.pipe(d).pipe(res)}catch(err){console.error('[download] failed: '+err.message);if(!res.headersSent)res.status(500).json({error:'Could not read this file right now. Please try again.'});else res.destroy()}}
const app=express();app.set('trust proxy',1);
app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'","data:"],objectSrc:["'none'"],frameAncestors:["'none'"]}}}));
app.use(express.json({limit:'50kb'}));app.use(cookie());
app.use('/api',rl({windowMs:60000,limit:300}));
app.use('/api',(q,r,n)=>{r.set('Cache-Control','no-store');n()});
app.get('/api/health',(q,r)=>r.json({ok:1,version:require('./package.json').version}));
app.get('/api/config',(q,r)=>r.json({google:!!(process.env.GOOGLE_CLIENT_ID&&process.env.GOOGLE_CLIENT_SECRET),mail:mailOn()}));
const authLimit=rl({windowMs:15*60000,limit:20,message:{error:'Too many attempts. Try again later.'}});
const loginLimit=rl({windowMs:15*60000,limit:20,skipSuccessfulRequests:true,message:{error:'Too many failed sign-in attempts. Try again in a few minutes.'}}); // only failures count, so many people on one Wi-Fi can still sign in
const regLimit=rl({windowMs:60*60000,limit:20,message:{error:'Too many accounts created from this network. Try again later.'}});
const pubLimit=rl({windowMs:15*60000,limit:20,skipSuccessfulRequests:true,message:{error:'Too many failed attempts. Try again in a few minutes.'}}); // only failed attempts count, so normal downloads are never blocked
const IDLE=10*60*1000,ABS=12*3600*1000; // signed out after 10 minutes without activity, or 12 hours in total
const setSession=(res,u,abs)=>res.cookie('st',jwt.sign({id:u.id,tv:u.tv||0,abs:abs||Date.now()+ABS},JWT,{expiresIn:Math.floor(IDLE/1000)}),{httpOnly:true,sameSite:'strict',secure:prod,maxAge:IDLE});
const auth=(req,res,next)=>{try{const p=jwt.verify(req.cookies.st,JWT);req.u=db.prepare('SELECT * FROM users WHERE id=?').get(p.id);if(!req.u||(req.u.tv||0)!==(p.tv||0)||(p.abs&&p.abs<Date.now()))throw 0;if(!BILLING||!PLANS[req.u.plan])req.u.plan='free';setSession(res,req.u,p.abs);next()}catch{res.clearCookie('st');res.status(401).json({error:'Not signed in',expired:true})}};
const pub=u=>({id:u.id,email:u.email,name:u.name,plan:u.plan,since:u.created,google:!!u.google,hasPassword:u.pwset!==0,limits:PLANS[u.plan]});
const used=id=>db.prepare('SELECT COALESCE(SUM(size),0) s FROM files WHERE user_id=?').get(id).s;
app.post('/api/auth/register',regLimit,(req,res)=>{const email=String(req.body?.email||'').trim(),password=req.body?.password,name=String(req.body?.name||'').trim();
 if(!/^\S+@\S+\.\S+$/.test(email)||typeof password!=='string'||password.length<10)return res.status(400).json({error:'Valid email and a password of 10+ characters required'});
 if(db.prepare('SELECT 1 FROM users WHERE email=?').get(email.toLowerCase()))return res.status(409).json({error:'Email already registered'});
 const u={id:uid(),email:email.toLowerCase(),name:name.slice(0,80),hash:bcrypt.hashSync(password,12),plan:'free',stripe_customer:null,created:now()};
 db.prepare('INSERT INTO users(id,email,name,hash,plan,stripe_customer,created) VALUES(@id,@email,@name,@hash,@plan,@stripe_customer,@created)').run(u);setSession(res,u);log(u.id,'auth.register','',req);res.json(pub(u))});
app.post('/api/auth/login',loginLimit,(req,res)=>{const{email,password}=req.body||{};const u=db.prepare('SELECT * FROM users WHERE email=?').get(String(email||'').trim().toLowerCase());
 if(u&&u.google&&u.pwset===0)return res.status(401).json({error:'This account was created with Google. Click “Continue with Google”, or use “Forgot password” to add a password.'});
 if(!u||!bcrypt.compareSync(String(password||''),u.hash)){return res.status(401).json({error:'Invalid email or password'})}
 setSession(res,u);log(u.id,'auth.login','',req);res.json(pub(u))});
app.post('/api/auth/forgot',authLimit,async(req,res)=>{const email=String(req.body?.email||'').trim().toLowerCase();
 if(!mailOn())return res.status(503).json({error:'Password reset needs email to be set up on this server. Please contact the site owner.'});
 if(!EMAIL_RE.test(email))return res.status(400).json({error:'Enter a valid email address'});
 const u=db.prepare('SELECT id FROM users WHERE email=?').get(email);
 if(u&&db.prepare('SELECT COUNT(*) c FROM resets WHERE user_id=? AND created>?').get(u.id,now()-36e5).c<5){
  const code=String(crypto.randomInt(0,1e6)).padStart(6,'0');db.prepare('UPDATE resets SET expires=0 WHERE user_id=?').run(u.id);
  db.prepare('INSERT INTO resets(user_id,code_hash,expires,created) VALUES(?,?,?,?)').run(u.id,sha(u.id+':reset:'+code),now()+15*60000,now());
  await sendMail(email,`Your Sentinel password reset code: ${code}`,wrapMail(`<h2 style="color:#006838;margin:0 0 8px">Reset your password</h2><p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:10px 0">${code}</p><p>Enter this code in Sentinel to choose a new password. It expires in 15 minutes.</p><p style="color:#5d6b63;font-size:13px">If you did not ask for this, ignore this email. Your password has not changed.</p>`),`Your Sentinel password reset code is ${code}. It expires in 15 minutes. If you did not ask for this, ignore this email.`)}
 res.json({ok:1})}); // same answer whether or not the address has an account
app.post('/api/auth/reset',authLimit,(req,res)=>{const email=String(req.body?.email||'').trim().toLowerCase(),code=String(req.body?.code||'').replace(/\D/g,''),pw=req.body?.password,bad=()=>res.status(400).json({error:'That code is incorrect or has expired'});
 if(typeof pw!=='string'||pw.length<10)return res.status(400).json({error:'New password must be at least 10 characters'});
 const u=db.prepare('SELECT * FROM users WHERE email=?').get(email);if(!u)return bad();
 const o=db.prepare('SELECT rowid AS rid,* FROM resets WHERE user_id=? AND expires>? ORDER BY created DESC LIMIT 1').get(u.id,now());if(!o||o.tries>=5)return bad();
 db.prepare('UPDATE resets SET tries=tries+1 WHERE rowid=?').run(o.rid);if(!cmp(o.code_hash,sha(u.id+':reset:'+code)))return bad();
 db.prepare('UPDATE resets SET expires=0 WHERE user_id=?').run(u.id);
 db.prepare('UPDATE users SET hash=?,pwset=1,tv=COALESCE(tv,0)+1 WHERE id=?').run(bcrypt.hashSync(pw,12),u.id);log(u.id,'auth.password_reset','',req);
 const nu=db.prepare('SELECT * FROM users WHERE id=?').get(u.id);setSession(res,nu);res.json(pub(nu))}); // also signs them in; other devices are signed out
app.post('/api/auth/logout',(req,res)=>{res.clearCookie('st');res.json({ok:1})});
// Google sign-in (OAuth 2.0 authorization-code flow). Needs GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET; redirect URI = APP_URL + /api/auth/google/callback
const gBase=req=>baseUrl(req);
app.get('/api/auth/google',(req,res)=>{const id=process.env.GOOGLE_CLIENT_ID;if(!id||!process.env.GOOGLE_CLIENT_SECRET)return res.redirect('/?auth_error=google_off');
 const state=crypto.randomBytes(16).toString('hex');res.cookie('gs',state,{httpOnly:true,sameSite:'lax',secure:prod,maxAge:600000});
 console.log('[google] starting sign-in. redirect_uri = '+gBase(req)+'/api/auth/google/callback');
 res.redirect('https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:id,redirect_uri:gBase(req)+'/api/auth/google/callback',response_type:'code',scope:'openid email profile',state,prompt:'select_account'}))});
app.get('/api/auth/google/callback',authLimit,async(req,res)=>{try{const{code,state}=req.query;if(req.query.error)throw new Error('Google returned "'+String(req.query.error).slice(0,60)+'". If this is access_denied: the person cancelled, or their Google account is not listed under Test users while the app is in Testing mode.');if(!code||!state||state!==req.cookies.gs)throw new Error('state check failed: the sign-in cookie was missing or different. Usual causes: the browser blocked cookies, the link was opened in another browser, or the server restarted during sign-in.');res.clearCookie('gs');
 const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:String(code),client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,redirect_uri:gBase(req)+'/api/auth/google/callback',grant_type:'authorization_code'})}),t=await r.json();if(!r.ok||!t.access_token)throw new Error('Google rejected the sign-in code ('+(t.error||r.status)+(t.error_description?': '+String(t.error_description).slice(0,120):'')+'). invalid_client = wrong GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET on this server (check for extra spaces, or an old rotated secret). redirect_uri_mismatch = the address registered in Google Cloud differs from: '+gBase(req)+'/api/auth/google/callback');
 const p=await(await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+t.access_token}})).json();if(!p.email||p.email_verified!==true)throw new Error('the Google account has no verified email address');
 const email=String(p.email).toLowerCase();let u=db.prepare('SELECT * FROM users WHERE email=?').get(email);
 let note='';
 if(!u){u={id:uid(),email,name:String(p.name||'').slice(0,80),hash:bcrypt.hashSync(crypto.randomBytes(32).toString('hex'),12),plan:'free',stripe_customer:null,created:now()};db.prepare('INSERT INTO users(id,email,name,hash,plan,stripe_customer,created) VALUES(@id,@email,@name,@hash,@plan,@stripe_customer,@created)').run(u);db.prepare('UPDATE users SET google=1,pwset=0 WHERE id=?').run(u.id);u.google=1;log(u.id,'auth.register','google',req)}
 else if(!u.google){ // existing email+password account: Google now proves who owns this email. Disable the old password and end old sessions, so anyone who pre-registered this email loses access.
  db.prepare('UPDATE users SET google=1,pwset=0,hash=?,tv=COALESCE(tv,0)+1 WHERE id=?').run(bcrypt.hashSync(crypto.randomBytes(32).toString('hex'),12),u.id);u=db.prepare('SELECT * FROM users WHERE id=?').get(u.id);log(u.id,'auth.google_linked','',req);note='?notice=google_linked'}
 else log(u.id,'auth.login','google',req);
 setSession(res,u);res.redirect('/'+note)}catch(e){console.error('[google] sign-in failed: '+e.message);res.redirect('/?auth_error=google_failed')}});
app.get('/api/me',auth,(req,res)=>res.json({...pub(req.u),used:used(req.u.id),plans:PLANS,billing:BILLING,mail:mailOn(),waitlist:db.prepare('SELECT plan FROM waitlist WHERE user_id=?').all(req.u.id).map(r=>r.plan)}));
const upload=multer({dest:TMP,limits:{fileSize:2*GB}});
app.get('/api/files',auth,(req,res)=>res.json(db.prepare('SELECT id,name,size,mime,created,starred,trashed FROM files WHERE user_id=? ORDER BY created DESC').all(req.u.id)));
app.post('/api/files',auth,upload.single('file'),async(req,res)=>{const f=req.file,P=PLANS[req.u.plan],rm=()=>f&&fs.rm(f.path,()=>{});
 if(!f)return res.status(400).json({error:'No file'});
 const name=path.basename(f.originalname).slice(0,200);
 if(BLOCK.test(name)){rm();return res.status(400).json({error:'Executable file types are blocked for safety'})}
 if(f.size>P.maxFile){rm();return res.status(413).json({error:`${P.name} plan allows files up to ${Math.round(P.maxFile/MB)} MB`})}
 if(used(req.u.id)+f.size>P.quota){rm();return res.status(402).json({error:'Storage full. Delete files you no longer need to free up space.'})}
 const id=uid(),key=crypto.randomBytes(32),iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);
 try{const src=fs.createReadStream(f.path);src.on('error',err=>c.destroy(err));src.pipe(c);await store.write(id,c);
  db.prepare('INSERT INTO files(id,user_id,name,size,mime,iv,tag,wkey,created) VALUES(?,?,?,?,?,?,?,?,?)').run(id,req.u.id,name,f.size,f.mimetype,iv.toString('hex'),c.getAuthTag().toString('hex'),wrap(key),now());
  log(req.u.id,'file.upload',name,req);res.json({id,name,size:f.size})}
 catch(err){console.error('[upload] failed: '+err.message);store.remove(id);res.status(500).json({error:'Upload failed. Please try again.'})}
 finally{rm()}});
const own=(req)=>db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(req.params.id,req.u.id);
app.get('/api/files/:id/download',auth,(req,res)=>{const f=own(req);if(!f)return res.sendStatus(404);log(req.u.id,'file.download',f.name,req);sendFile(f,res)});
app.delete('/api/files/:id',auth,(req,res)=>{const f=own(req);if(!f)return res.sendStatus(404);db.prepare('DELETE FROM files WHERE id=?').run(f.id);store.remove(f.id);log(req.u.id,'file.delete',f.name,req);res.json({ok:1})});
// share links
app.get('/api/links',auth,(req,res)=>res.json(db.prepare("SELECT l.id,f.name,l.expires,l.max_dl,l.dl,l.revoked,l.created,l.restricted,(l.token_enc IS NOT NULL) canCopy,(l.pw_hash IS NOT NULL) pw,(SELECT group_concat(email,',') FROM link_emails e WHERE e.link_id=l.id) emails FROM links l JOIN files f ON f.id=l.file_id WHERE l.user_id=? ORDER BY l.created DESC").all(req.u.id).map(r=>({...r,emails:r.emails?r.emails.split(','):[]}))));
app.post('/api/links',auth,async(req,res)=>{const{fileId,hours=24,password,maxDownloads}=req.body||{},f=db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(fileId,req.u.id),P=PLANS[req.u.plan];
 if(!f)return res.sendStatus(404);
 if(db.prepare('SELECT COUNT(*) c FROM links WHERE user_id=? AND revoked=0 AND expires>?').get(req.u.id,now()).c>=P.links)return res.status(402).json({error:'Active link limit reached. Revoke a link you no longer need.'});
 if((password||maxDownloads)&&BILLING&&req.u.plan==='free')return res.status(402).json({error:'Passwords and download limits are Plus features.'});
 const emails=[...new Set((Array.isArray(req.body.emails)?req.body.emails:[]).map(e=>String(e).trim().toLowerCase()).filter(Boolean))];
 if(emails.length>10)return res.status(400).json({error:'You can invite up to 10 people per link'});
 if(emails.some(e=>!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)||e.length>200))return res.status(400).json({error:'One of the email addresses is not valid'});
 if(emails.length&&!mailOn())return res.status(503).json({error:'Sharing with specific people needs email to be set up on this server'});
 if(emails.length&&db.prepare("SELECT COUNT(*) c FROM audit WHERE user_id=? AND action='link.invite' AND ts>?").get(req.u.id,now()-864e5).c+emails.length>50)return res.status(429).json({error:'Daily invite limit reached (50). Try again tomorrow.'});
 const token=crypto.randomBytes(32).toString('base64url'),h=Math.min(Math.max(+hours||24,5/60),P.maxHours),lid=uid();
 db.prepare('INSERT INTO links(id,file_id,user_id,token_hash,pw_hash,expires,max_dl,created,restricted,token_enc) VALUES(?,?,?,?,?,?,?,?,?,?)').run(lid,f.id,req.u.id,sha(token),password?bcrypt.hashSync(String(password),10):null,now()+h*36e5,Math.floor(+maxDownloads)>0?Math.floor(+maxDownloads):null,now(),emails.length?1:0,wrap(Buffer.from(token)));
 const url=`${baseUrl(req)}/s/${token}`;
 log(req.u.id,'link.create',f.name+(emails.length?' (specific people)':''),req);
 let sent=0;for(const e of emails){db.prepare('INSERT OR IGNORE INTO link_emails(link_id,email) VALUES(?,?)').run(lid,e);log(req.u.id,'link.invite',`${f.name} to ${e}`,req);if(await inviteMail(req.u,e,f.name,url,String(req.body.message||'').slice(0,300)))sent++}
 res.json({url,invited:emails.length,emailed:sent})});
const myLink=req=>db.prepare('SELECT l.*,f.name fname FROM links l JOIN files f ON f.id=l.file_id WHERE l.id=? AND l.user_id=?').get(req.params.id,req.u.id);
app.get('/api/links/:id/url',auth,(req,res)=>{const l=myLink(req);if(!l||!l.token_enc)return res.sendStatus(404);res.json({url:`${baseUrl(req)}/s/${unwrap(l.token_enc).toString()}`})});
app.post('/api/links/:id/emails',auth,async(req,res)=>{const l=myLink(req);if(!l||!l.token_enc)return res.sendStatus(404);if(!mailOn())return res.status(503).json({error:'Email is not set up on this server'});
 const emails=[...new Set((Array.isArray(req.body.emails)?req.body.emails:[]).map(e=>String(e).trim().toLowerCase()).filter(Boolean))];
 if(!emails.length||emails.some(e=>!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)||e.length>200))return res.status(400).json({error:'Enter valid email addresses'});
 if(db.prepare('SELECT COUNT(*) c FROM link_emails WHERE link_id=?').get(l.id).c+emails.length>10)return res.status(400).json({error:'A link can have up to 10 people'});
 if(db.prepare("SELECT COUNT(*) c FROM audit WHERE user_id=? AND action='link.invite' AND ts>?").get(req.u.id,now()-864e5).c+emails.length>50)return res.status(429).json({error:'Daily invite limit reached (50). Try again tomorrow.'});
 db.prepare('UPDATE links SET restricted=1 WHERE id=?').run(l.id);const url=`${baseUrl(req)}/s/${unwrap(l.token_enc).toString()}`;let sent=0;
 for(const e of emails){db.prepare('INSERT OR IGNORE INTO link_emails(link_id,email) VALUES(?,?)').run(l.id,e);log(req.u.id,'link.invite',`${l.fname} to ${e}`,req);if(await inviteMail(req.u,e,l.fname,url,String(req.body.message||'').slice(0,300)))sent++}
 res.json({ok:1,invited:emails.length,emailed:sent})});
app.delete('/api/links/:id/emails/:email',auth,(req,res)=>{const l=myLink(req);if(!l)return res.sendStatus(404);db.prepare('DELETE FROM link_emails WHERE link_id=? AND email=?').run(l.id,String(req.params.email).toLowerCase());log(req.u.id,'link.uninvite',`${l.fname} from ${req.params.email}`,req);res.json({ok:1})});
app.delete('/api/links/:id',auth,(req,res)=>{db.prepare('UPDATE links SET revoked=1 WHERE id=? AND user_id=?').run(req.params.id,req.u.id);log(req.u.id,'link.revoke',req.params.id,req);res.json({ok:1})});
const getLink=t=>{const l=db.prepare('SELECT l.*,f.name,f.size FROM links l JOIN files f ON f.id=l.file_id WHERE token_hash=? AND f.trashed IS NULL').get(sha(t));
 return l&&!l.revoked&&l.expires>now()&&(!l.max_dl||l.dl<l.max_dl)?l:null};
app.get('/api/public/:t',(req,res)=>{const l=getLink(req.params.t);if(!l)return res.status(404).json({error:'This link is invalid, expired, or revoked.'});res.json({name:l.name,size:l.size,restricted:!!l.restricted,pw:!!l.pw_hash,expires:l.expires,left:l.max_dl?l.max_dl-l.dl:null})});
const EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]+$/,cmp=(a,b)=>a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
app.post('/api/public/:t/code',authLimit,async(req,res)=>{const l=getLink(req.params.t);if(!l||!l.restricted)return res.status(404).json({error:'This link is invalid, expired, or revoked.'});
 const email=String(req.body?.email||'').trim().toLowerCase();if(!EMAIL_RE.test(email))return res.status(400).json({error:'Enter a valid email address'});
 const allowed=db.prepare('SELECT 1 FROM link_emails WHERE link_id=? AND email=?').get(l.id,email),recent=db.prepare('SELECT COUNT(*) c FROM otps WHERE link_id=? AND email=? AND created>?').get(l.id,email,now()-36e5).c;
 if(allowed&&recent<5){const code=String(crypto.randomInt(0,1e6)).padStart(6,'0');
  db.prepare('UPDATE otps SET expires=0 WHERE link_id=? AND email=?').run(l.id,email);
  db.prepare('INSERT INTO otps(id,link_id,email,code_hash,expires,created) VALUES(?,?,?,?,?,?)').run(uid(),l.id,email,sha(l.id+':'+email+':'+code),now()+10*60000,now());
  await sendMail(email,`Your Sentinel access code: ${code}`,wrapMail(`<h2 style="color:#006838;margin:0 0 8px">Your access code</h2><p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:10px 0">${code}</p><p>Enter this code to download <b>${esc(l.name)}</b>. It expires in 10 minutes.</p><p style="color:#5d6b63;font-size:13px">If you did not ask for this, ignore this email.</p>`),`Your Sentinel access code is ${code}. It expires in 10 minutes.`)}
 res.json({ok:1})}); // same answer whether or not the address has access, so nobody can probe who was invited
app.post('/api/public/:t/verify',pubLimit,(req,res)=>{const l=getLink(req.params.t);if(!l||!l.restricted)return res.status(404).json({error:'This link is invalid, expired, or revoked.'});
 const email=String(req.body?.email||'').trim().toLowerCase(),code=String(req.body?.code||'').replace(/\D/g,''),bad=()=>res.status(401).json({error:'That code is incorrect or has expired'});
 const o=db.prepare('SELECT * FROM otps WHERE link_id=? AND email=? AND expires>? ORDER BY created DESC LIMIT 1').get(l.id,email,now());if(!o||o.tries>=5)return bad();
 db.prepare('UPDATE otps SET tries=tries+1 WHERE id=?').run(o.id);if(!cmp(o.code_hash,sha(l.id+':'+email+':'+code)))return bad();
 db.prepare('UPDATE otps SET expires=0 WHERE id=?').run(o.id);if(!db.prepare('SELECT 1 FROM link_emails WHERE link_id=? AND email=?').get(l.id,email))return bad();
 res.json({grant:jwt.sign({typ:'grant',lid:l.id,email},JWT,{expiresIn:'15m'})})});
app.post('/api/public/:t/download',pubLimit,(req,res)=>{const l=getLink(req.params.t);if(!l)return res.status(404).json({error:'This link is invalid, expired, or revoked.'});
 let actor='Anyone with the link';
 if(l.restricted){try{const g=jwt.verify(String(req.body?.grant||''),JWT);if(g.typ!=='grant'||g.lid!==l.id||!db.prepare('SELECT 1 FROM link_emails WHERE link_id=? AND email=?').get(l.id,g.email))throw 0;actor=g.email}catch{return res.status(403).json({error:'Please confirm your email to download this file.',needsEmail:true})}}
 if(l.pw_hash&&!bcrypt.compareSync(String(req.body?.password||''),l.pw_hash))return res.status(401).json({error:'Incorrect password'});
 if(!db.prepare('UPDATE links SET dl=dl+1 WHERE id=? AND (max_dl IS NULL OR dl<max_dl)').run(l.id).changes)return res.status(404).json({error:'This link has reached its download limit.'});log(l.user_id,'link.download',l.name,req,actor);sendFile(db.prepare('SELECT * FROM files WHERE id=?').get(l.file_id),res)});
db.exec('CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,link_id TEXT,file_id TEXT,reason TEXT,ip TEXT,ts INTEGER)');
app.post('/api/public/:t/report',authLimit,(req,res)=>{const l=db.prepare('SELECT l.*,f.name FROM links l JOIN files f ON f.id=l.file_id WHERE token_hash=?').get(sha(req.params.t));if(!l)return res.status(404).json({error:'Link not found'});
 db.prepare('INSERT INTO reports(link_id,file_id,reason,ip,ts) VALUES(?,?,?,?,?)').run(l.id,l.file_id,String(req.body?.reason||'').slice(0,500),req.ip,now());log(l.user_id,'link.reported',l.name,req,'Someone with the link');res.json({ok:1})});
app.post('/api/waitlist',auth,(req,res)=>{const p=String(req.body?.plan||'');if(!PLANS[p]||p==='free')return res.sendStatus(400);db.prepare('INSERT OR IGNORE INTO waitlist(user_id,plan,ts) VALUES(?,?,?)').run(req.u.id,p,now());log(req.u.id,'plan.waitlist',PLANS[p].name,req);res.json({ok:1})});
app.delete('/api/waitlist/:plan',auth,(req,res)=>{db.prepare('DELETE FROM waitlist WHERE user_id=? AND plan=?').run(req.u.id,String(req.params.plan));res.json({ok:1})});
app.get('/api/activity',auth,(req,res)=>res.json(db.prepare('SELECT action,detail,ip,ts,actor FROM audit WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.u.id)));

app.patch('/api/files/:id',auth,(req,res)=>{const f=own(req);if(!f)return res.sendStatus(404);const{name,starred,trashed}=req.body||{};
 if(typeof name==='string'&&name.trim()&&!BLOCK.test(name))db.prepare('UPDATE files SET name=? WHERE id=?').run(path.basename(name).slice(0,200),f.id);
 if(starred!==undefined)db.prepare('UPDATE files SET starred=? WHERE id=?').run(starred?1:0,f.id);
 if(trashed!==undefined){db.prepare('UPDATE files SET trashed=? WHERE id=?').run(trashed?now():null,f.id);log(req.u.id,trashed?'file.trash':'file.restore',f.name,req)}res.json({ok:1})});
app.post('/api/me/signout-all',auth,(req,res)=>{const tv=(req.u.tv||0)+1;db.prepare('UPDATE users SET tv=? WHERE id=?').run(tv,req.u.id);setSession(res,{id:req.u.id,tv});log(req.u.id,'auth.signout_all','',req);res.json({ok:1})});
app.patch('/api/me',auth,(req,res)=>{db.prepare('UPDATE users SET name=? WHERE id=?').run(String(req.body?.name||'').slice(0,80),req.u.id);log(req.u.id,'profile.update','',req);res.json({ok:1})});
app.post('/api/me/password',authLimit,auth,(req,res)=>{const{current,next}=req.body||{};
 if(req.u.pwset!==0){if(!bcrypt.compareSync(String(current||''),req.u.hash))return res.status(401).json({error:'Current password is incorrect'});if(current===next)return res.status(400).json({error:'Choose a password different from your current one'})}
 if(String(next||'').length<10)return res.status(400).json({error:'New password must be at least 10 characters'});
 const tv=(req.u.tv||0)+1;db.prepare('UPDATE users SET hash=?,pwset=1,tv=? WHERE id=?').run(bcrypt.hashSync(String(next),12),tv,req.u.id);setSession(res,{id:req.u.id,tv});
 log(req.u.id,req.u.pwset===0?'auth.password_set':'auth.password','',req);res.json({ok:1})});
app.delete('/api/me',authLimit,auth,(req,res)=>{if(req.u.google){if(req.body?.confirm!=='DELETE')return res.status(400).json({error:'Type DELETE to confirm'})}else if(!bcrypt.compareSync(String(req.body?.password||''),req.u.hash))return res.status(401).json({error:'Password is incorrect'});
 db.prepare('SELECT id FROM files WHERE user_id=?').all(req.u.id).forEach(f=>store.remove(f.id));
 db.prepare('DELETE FROM links WHERE user_id=?').run(req.u.id);db.prepare('DELETE FROM audit WHERE user_id=?').run(req.u.id);db.prepare('DELETE FROM users WHERE id=?').run(req.u.id);res.clearCookie('st');res.json({ok:1})});
// converter (nothing is stored)
const cvUp=multer({dest:TMP,limits:{fileSize:50*MB}});
const readVault=async f=>{const d=crypto.createDecipheriv('aes-256-gcm',unwrap(f.wkey),Buffer.from(f.iv,'hex'));d.setAuthTag(Buffer.from(f.tag,'hex'));return Buffer.concat([d.update(await store.readBuffer(f.id)),d.final()])};
let cvChain=Promise.resolve();const cvLock=fn=>{const r=cvChain.then(fn,fn);cvChain=r.catch(()=>{});return r}; // one conversion at a time keeps memory low
app.get('/api/convert/formats',(q,r)=>r.json(FORMATS));
app.post('/api/convert',auth,cvUp.single('file'),async(req,res)=>{try{let buf,name;const to=String(req.body.to||'').toLowerCase();
 if(req.file){buf=fs.readFileSync(req.file.path);name=path.basename(req.file.originalname)}
 else{const f=db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(req.body.fileId,req.u.id);if(!f)return res.status(400).json({error:'Choose a file first'});buf=await readVault(f);name=f.name}
 const ext=(name.split('.').pop()||'').toLowerCase(),out=await cvLock(()=>convert(buf,ext,to));
 log(req.u.id,'file.convert',`${name} to ${to}`,req);res.set('Content-Type','application/octet-stream').send(out)}
 catch(e){res.status(400).json({error:'Conversion failed: '+String(e.message).slice(0,140)})}finally{req.file&&fs.rm(req.file.path,()=>{})}});
app.use(express.static(path.join(__dirname,'public')));
app.get('/s/:t',(q,r)=>r.sendFile(path.join(__dirname,'public/index.html')));
app.use((e,req,res,next)=>{console.error(e.message);res.status(500).json({error:'Server error'})});
process.on('unhandledRejection',e=>console.error('unhandled:',e));
setInterval(()=>fs.readdir(TMP,(e,l)=>(l||[]).forEach(f=>fs.stat(path.join(TMP,f),(e2,st)=>st&&Date.now()-st.mtimeMs>36e5&&fs.rm(path.join(TMP,f),()=>{})))),6e5).unref(); // clear abandoned upload temp files
const sync=dbsync.attach(db,D);
app.listen(process.env.PORT||3000,()=>{const port=process.env.PORT||3000,base=(process.env.APP_URL||process.env.RENDER_EXTERNAL_URL||'http://localhost:'+port).replace(/\/+$/,'');
 console.log('Sentinel running on :'+port);
 store.check().then(w=>console.log('Storage: '+w+(sync.enabled?' (files and database are kept in the bucket)':'')),err=>console.error('Storage: PROBLEM reaching the bucket: '+err.message+'. Uploads will fail until the S3_* settings are fixed.'));
 if(process.env.GOOGLE_CLIENT_ID&&process.env.GOOGLE_CLIENT_SECRET)console.log('Google sign-in: ON. In Google Cloud, the authorized redirect URI must be exactly: '+base+'/api/auth/google/callback');
 else console.log('Google sign-in: OFF (add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). Redirect URI to register in Google Cloud: '+base+'/api/auth/google/callback');
 console.log('Email (for sharing with specific people): '+(mailOn()?'ON ('+(MAILP()==='console'?'printed to this console':MAILP())+')':'OFF (set MAIL_PROVIDER, an API key and MAIL_FROM)'));
 if(prod&&!process.env.APP_URL&&!process.env.RENDER_EXTERNAL_URL)console.log('WARNING: APP_URL is not set, so share links and Google sign-in may use the wrong address.')});
