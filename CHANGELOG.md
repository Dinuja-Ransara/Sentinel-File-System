# Changelog
## 1.1.0
- Mobile layout: slide-out menu, upload button, every page fits phone screens
- Automatic sign-out after 10 minutes of inactivity (warning at 9 minutes; 12-hour absolute limit)
- Change password dialog (also lets Google users add a password); other devices are signed out
- Share with specific people by email: invite emails, 6-digit one-time code to open, add or remove people, copy link again
- Activity log records who did each action (name, or the email of the person who downloaded)
- Converter now supports 86 conversions: HEIC, SVG, Word (DOCX), PDF to text, Markdown, HTML, TSV, YAML and Excel (XLSX) in addition to images, CSV and JSON
- Plans page: only Starter is available; Plus and Pro show Coming soon with a Notify me list; new storage sizes and prices (see PRICING.md)
- Render support: DATA_DIR setting, RENDER_EXTERNAL_URL fallback, render.yaml, deploy/DEPLOY-RENDER.md
- Stopped all looping animations (logo shine, storage bar sweep, upload glow)
- Fixes: dialogs scroll on short screens; successful downloads no longer count toward the failed-attempt limit
## 1.0.0
First public release: the free Starter plan.
- AES-256-GCM encrypted storage (5 GB, files up to 100 MB)
- Expiring share links with optional password and download limit; instant revoke
- File converter (images, text to PDF, CSV/JSON)
- Trash, starred files, search, rename, storage manager, activity log
- Sign in with Google or email, account management, sign out of all devices, abuse reporting
- Security: linking Google to an existing email account disables the old password; API responses are never cached; abandoned upload temp files are cleaned up
## Planned: 2.0.0
Paid plans (Plus, Pro) with a payment provider, email verification and password reset.
