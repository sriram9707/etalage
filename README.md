# Etalage Studio

Portfolio site for Etalage Studio, served by a small Bun server on Railway.

- `/` Dutch, `/en/` English (hreflang, canonical, sitemap, structured data)
- `POST /api/request` saves form requests to Postgres (rate-limited, honeypot)
- `/admin` lists requests (login `admin` / `ADMIN_PASSWORD`), CSV export at `/admin/export.csv`

## Railway variables
| Variable | |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `SITE_URL` | your public URL, e.g. `https://etalage.studio` |
| `ADMIN_PASSWORD` | set it yourself in Railway |
| `RESEND_API_KEY`, `NOTIFY_EMAIL` | optional e-mail for every new request |

Run locally: `bun server.ts`
