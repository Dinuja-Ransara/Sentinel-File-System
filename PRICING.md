# Pricing for Sentinel v2 (paid plans)

All competitor and cost figures are approximate (researched November 2026). Check each provider's page before you publish prices.

## What it costs you
| Item | Approx. cost |
|---|---|
| Backblaze B2 object storage | about $6.95 per TB per month ($0.007/GB), downloads mostly free |
| Cloudflare R2 object storage | about $0.015 per GB per month ($15/TB), no download fees |
| Render persistent disk | about $0.25 per GB per month ($250/TB) |
| Polar.sh (merchant of record, handles tax) for new sellers | about 5% + $0.50 per payment, plus extra on international cards |

**The key finding: Render's disk costs ~35x more than B2.** 200 GB on a Render disk is about $50/month, ten times the price of the Plus plan. Paid plans can only be profitable if uploaded files live in object storage (B2 or R2), not on the Render disk. Plan that move before launching Plus and Pro.

## What others charge (approx., per month)
Google One 200 GB about $2.99, 2 TB about $9.99. iCloud 200 GB $2.99, 2 TB $9.99. Proton Drive 200 GB about $4.99 monthly (about $3.99 on an annual plan).
MEGA about $3.70 to $5.55 for 200 to 400 GB. Dropbox 2 TB $11.99 monthly (about $9.99 yearly).
Free tiers: Google 15 GB, MEGA 20 GB, Proton 5 GB, iCloud 5 GB, Dropbox 2 GB.

## Recommended plans
| Plan | Price | Storage | Max file | Active links | Longest link |
|---|---|---|---|---|---|
| Starter | Free | 5 GB | 100 MB | 10 | 7 days |
| Plus | $4.99/mo or $49/yr | 200 GB | 1 GB | 100 | 30 days |
| Pro | $9.99/mo or $99/yr | 1 TB | 2 GB | 1,000 | 1 year |

### Margin check per paying customer per month (fees + $0.50 for email, compute and support)
| Scenario | Storage cost | Left after fees and overhead | Margin |
|---|---|---|---|
| Plus, B2, user fills 40% | $0.56 | $3.18 | 64% |
| Plus, R2, user fills 40% | $1.20 | $2.54 | 51% |
| Plus, B2, user fills 100% | $1.39 | $2.35 | 47% |
| Plus, R2, user fills 100% | $3.00 | $0.74 | 15% |
| Pro, B2, 40% (410 GB) | $2.85 | $5.64 | 56% |
| Pro, B2, 100% | $7.12 | $1.37 | 14% |
| Pro, R2, 40% | $6.14 | $2.35 | 24% |
| Pro, R2, 100% | $15.36 | -$6.87 (loss) | negative |

So: **use B2 for storage** (R2 only makes sense for Plus). Both plans stay profitable even when a customer fills the whole quota.
Free users cost almost nothing: 5 GB full is about $0.035/month on B2, so 1,000 free users is roughly $35/month at worst.

## How to position it honestly
- Plus at $4.99 costs more than Google or iCloud 200 GB. You are not selling cheap storage; you are selling **safe sharing**: expiring links, passwords, download limits, sharing with named people only, and a built-in converter.
- Pro at $9.99 gives 1 TB while Google sells 2 TB at the same price. Aim Pro at people who send files to clients, not at people who only want space.
- Annual plans (about 18% off) improve cash flow and cut payment fees.
- Before charging real money you should have: email verification, password reset, object-storage backend, Terms and Privacy reviewed, and a refund policy.
- Check demand first: the "Notify me" buttons on the Plans page save a waitlist. Run `node scripts/admin.js waitlist` to see how many people want each plan.
