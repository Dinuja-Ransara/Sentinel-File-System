# Host Sentinel on Render

## Read this first: the free tier will erase your data
Render's **free** web service has an *ephemeral* disk and goes to sleep after about 15 minutes without visitors.
Sentinel keeps accounts, links and every encrypted upload in the `data/` folder, so on the free tier **all users and files
are deleted every time the service restarts, sleeps or redeploys**. Free is fine for a demo; it is not safe for real users.

To keep data you need ONE of these:
1. **Starter instance (about $7/month) plus a persistent disk (about $0.25 per GB per month)**. Cheapest way to run v1.0 for real. (Check render.com/pricing for current prices.)
2. **Move storage off Render** (files to Cloudflare R2 or Backblaze B2, database to Postgres). Needed before you sell big plans, and it can run on cheaper hosting. This is a code change that is not done yet.

## Option 1: Render with a persistent disk (recommended for now)
1. Push this project to GitHub. Render: **New -> Web Service** -> pick the repo and the `dinuja` (or `main`) branch.
   (Or use **New -> Blueprint**: the included `render.yaml` fills everything below in for you.)
2. Settings:
   - Runtime: **Node**
   - Build command: `npm ci --omit=dev`
   - Start command: `node server.js`
   - Instance type: **Starter** (a disk is not available on Free)
   - Health check path: `/api/health`
3. **Disks -> Add Disk**: name `sentinel-data`, mount path `/var/data`, size 1 GB to start (you can grow it, not shrink it).
4. **Environment** (add each):
   | Key | Value |
   |---|---|
   | `NODE_VERSION` | `24` |
   | `NODE_ENV` | `production` |
   | `DATA_DIR` | `/var/data`  (this makes Sentinel store everything on the disk) |
   | `JWT_SECRET` | 64+ random characters: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `MASTER_KEY` | exactly 64 hex characters, generated the same way. **Save a copy offline. If lost, every file is gone.** |
   | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | from Google Cloud (below) |
   | `MAIL_PROVIDER`, `BREVO_API_KEY` (or `RESEND_API_KEY`), `MAIL_FROM` | for sharing with specific people (below) |
   `APP_URL` is optional on Render: Sentinel uses Render's own `RENDER_EXTERNAL_URL`. Set it only if you add a custom domain.
5. Deploy. Open `https://YOUR-SERVICE.onrender.com/api/health`: you should see `{"ok":1,...}`.

## Google sign-in on Render
1. Google Cloud Console -> create a project -> **APIs & Services -> OAuth consent screen** (External). App name Sentinel, your support email.
   While testing, add your own Google account under **Test users**. Click **Publish app** when you want anyone to sign in.
2. **Credentials -> Create credentials -> OAuth client ID -> Web application**.
   **Authorized redirect URI** (exactly, no trailing slash): `https://YOUR-SERVICE.onrender.com/api/auth/google/callback`
   If you later add your own domain, add that domain's callback as well.
3. Copy the Client ID and Secret into Render's environment, then **Save, rebuild and deploy**.
4. Test: sign out -> **Continue with Google**. If Google says `redirect_uri_mismatch`, the address above does not match exactly.

## Email for "Share with specific people" (HTTPS email API, because Render blocks normal SMTP on free instances)
Pick one:
- **Brevo** (free: about 300 emails/day). Create an account, verify a *sender* email address (a single verified address is enough), create an API key.
  Set `MAIL_PROVIDER=brevo`, `BREVO_API_KEY=...`, `MAIL_FROM=Sentinel <your-verified-address@example.com>`.
- **Resend** (free tier). Needs a verified domain to send to other people.
  Set `MAIL_PROVIDER=resend`, `RESEND_API_KEY=...`, `MAIL_FROM=Sentinel <no-reply@yourdomain.com>`.
Without these, the "Specific people" option is shown as unavailable. Test it by sharing a file to your own second email address.

## Backups on Render
Render disks can be snapshotted from the dashboard, but also keep your own: use **Shell** on the service and run `node scripts/backup.js`,
then download `backups/*.tar.gz`. Remember the backup is useless without `MASTER_KEY`.

## Updating
Push to the connected branch; Render rebuilds automatically. Data on the disk is kept. A deploy causes a few seconds of downtime (disks mean one instance only).

## Quick checks after every deploy
Sign up with email, upload, share with a password, share to a specific email, convert a file, change your password, sign in with Google, wait 10 idle minutes and confirm you are signed out.
