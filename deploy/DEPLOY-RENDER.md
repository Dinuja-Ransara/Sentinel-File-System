# Host Sentinel on Render (and keep your accounts and files)

## Why accounts used to disappear
Render's **free** web service has an *ephemeral* disk and sleeps after about 15 minutes without visitors. Sentinel used to keep accounts, links and
uploads in a folder on that disk, so every sleep, restart or redeploy wiped them and people had to sign up again.

**Fixed in v1.2.** Give Sentinel a free S3-compatible storage bucket. It then keeps **uploaded files** and an **encrypted copy of the database**
in the bucket. When Render wipes the server's disk, Sentinel restores everything from the bucket on the next start. No paid disk needed.
(The bucket is optional: without it Sentinel behaves as before, and on free Render your data will be lost.)

## Step 1: create a bucket (pick one)
Free allowances and card requirements change; check the provider's pricing page before you sign up.
- **Cloudflare R2** (about 10 GB free). Create a bucket (any name). *R2 -> Manage API tokens -> Create API token -> Object Read & Write*. Note the **Access Key ID**, **Secret Access Key** and your **Account ID**.
  Endpoint: `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`   Region: `auto`
- **Backblaze B2** (about 10 GB free). Create a **private** bucket. *App Keys -> Add a New Application Key* limited to that bucket (read and write). Note the **keyID** and **applicationKey**.
  Endpoint is shown on the bucket page, like `https://s3.us-west-004.backblazeb2.com`   Region: the part after `s3.`, like `us-west-004`
- **Supabase Storage** (S3 protocol; about 1 GB free, 50 MB per file). Storage -> S3 Connection gives the endpoint, region and keys.

Keep the bucket **private**. Everything Sentinel puts there is already encrypted.

## Step 2: create the Render service
1. Push the project to GitHub. In Render: **New -> Web Service**, pick the repo and branch.
2. Settings: Runtime **Node**, Build command `npm ci --omit=dev`, Start command `node server.js` (or `npm start`), Health check path `/api/health`. Instance type **Free** is fine now.
3. **Environment** variables:
   | Key | Value |
   |---|---|
   | `NODE_VERSION` | `24` |
   | `NODE_ENV` | `production` |
   | `JWT_SECRET` | 64 random hex characters: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `MASTER_KEY` | exactly 64 hex characters, made the same way. **Save a copy offline. It also protects your database backup. If you lose it, all files and accounts are unrecoverable. Never change it.** |
   | `S3_ENDPOINT` | from step 1 |
   | `S3_BUCKET` | your bucket name |
   | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | from step 1 |
   | `S3_REGION` | from step 1 (`auto` for R2) |
   | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | optional, see below |
   | `MAIL_PROVIDER`, `BREVO_API_KEY` (or `RESEND_API_KEY`), `MAIL_FROM` | for password reset emails and sharing with specific people, see below |

   `APP_URL` is optional on Render (Sentinel uses Render's own address). Set it only if you add a custom domain.
4. Deploy, then open the **Logs**. You should see:
   - `Storage: bucket "..." at ... (files and database are kept in the bucket)`
   - `[db-sync] No snapshot in the bucket yet: starting with a fresh database.` on the very first start, and
     `[db-sync] Restored your database from the bucket.` on later starts.

   If you see `Storage: PROBLEM reaching the bucket`, check the S3 settings. If startup says `STARTUP BLOCKED`, read the message: it stops on purpose to protect your data (for example, a different `MASTER_KEY`).
5. Open `https://YOUR-SERVICE.onrender.com/api/health`: `{"ok":1,...}`.

## Prove it works (2 minutes)
Create an account and upload a file. Wait 10 seconds. In Render click **Manual Deploy -> Clear build cache & deploy** (or Restart). Sign in again: your account and file must still be there.

## How it stays safe
- Files are encrypted before upload; the bucket never sees readable data.
- The database is snapshotted a few seconds after any change, and on shutdown. Snapshots are encrypted with a key derived from `MASTER_KEY`. The latest copy plus 24 rolling hourly copies are kept.
- If the server is killed abruptly, a change made in the last 3 seconds can be lost. Nothing older is.
- On a free instance the app sleeps when idle and takes about a minute to wake. A free monitor such as UptimeRobot hitting `/api/health` every 5 minutes keeps it awake.
- Sentinel needs a single instance (do not scale to 2 or more).

## Forgot password and sharing with specific people need email
Render blocks normal SMTP on free instances, so Sentinel sends through an HTTPS email API. Pick one:
- **Brevo** (free: about 300 emails/day). Verify a *sender* email address and create an API key. Set `MAIL_PROVIDER=brevo`, `BREVO_API_KEY=...`, `MAIL_FROM=Sentinel <your-verified-address@example.com>`.
- **Resend** (free tier, needs a verified domain to email other people). Set `MAIL_PROVIDER=resend`, `RESEND_API_KEY=...`, `MAIL_FROM=Sentinel <no-reply@yourdomain.com>`.

Without email, the Forgot password screen explains that email is not set up. Test by resetting the password of your own second email address.

## Google sign-in
1. Google Cloud Console -> create a project -> **APIs & Services -> OAuth consent screen** (External). Add your own Google account under **Test users** while testing.
2. **Credentials -> Create credentials -> OAuth client ID -> Web application**. **Authorized redirect URIs** (exactly, no trailing slash):
   - `https://YOUR-SERVICE.onrender.com/api/auth/google/callback`
   - `http://localhost:3000/api/auth/google/callback` (for your own PC)
3. Put the Client ID and Secret into Render's environment and redeploy. Never commit the downloaded JSON file.
4. The startup log prints `Google sign-in: ON` and the exact redirect address to register. If sign-in fails, look for lines starting `[google]` in the logs: they say why.

## Updating
Push to the connected branch; Render rebuilds. Your data is restored from the bucket automatically.

## Other hosting options
- Render **Starter + persistent disk**: set `DATA_DIR` to the disk's mount path and leave the `S3_*` settings empty. Costs more.
- Your own server: `deploy/DEPLOY.md`.

## Checklist after every deploy
Sign up with email, sign out and sign in again, upload, share with a password, share with a specific email, convert a file, change your password, forgot password, sign in with Google, and wait 10 idle minutes to confirm you are signed out.
