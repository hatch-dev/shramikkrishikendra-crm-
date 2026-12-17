# Shramik CRM

Admin CRM for Shramik Krishi Kendra. It mirrors WooCommerce orders and products read-only, manages customers (de-duplication, consent, segments, lists), runs WhatsApp campaigns through the official WhatsApp Cloud API with an approval workflow, and provides reports, import/export and a full audit log.

```
frontend/   React 19 + TypeScript + Vite admin panel (TanStack Router/Query/Table, RHF + Zod, Tailwind 4, Radix, ECharts)
backend/    NestJS 12 on Fastify, REST under /api/v1, Prisma 7 + PostgreSQL, BullMQ + Redis, Swagger
postman/    Postman collection + environment generated from the OpenAPI document
docker-compose.yml   postgres, redis, api, worker, web (nginx)
```

## Quick start with Docker

```bash
cp .env.example .env
# Fill in POSTGRES_PASSWORD, JWT_ACCESS_SECRET, APP_ENCRYPTION_KEY, FILE_SIGNING_SECRET and BOOTSTRAP_ADMIN_*
# (generate secrets: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")
docker compose up -d --build
docker compose run --rm api node dist/scripts/seed-admin.js   # creates the Super Administrator once
```

Open http://localhost:8080 and sign in with `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`. Change the password under **Account** after the first sign-in. Then remove `BOOTSTRAP_ADMIN_PASSWORD` from `.env`.

- `api` applies pending Prisma migrations on start (`prisma migrate deploy`).
- `worker` runs the background queues (imports, WooCommerce webhooks and reconciliation, campaign sending, WhatsApp status updates, exports, list refresh, maintenance).
- `web` serves the built admin panel and proxies `/api` to the API, so the refresh cookie stays same-origin.
- For production, put the stack behind HTTPS. `COOKIE_SECURE=true` is required, and `API_PUBLIC_URL` must be the public HTTPS address, because WooCommerce and Meta deliver webhooks to `{API_PUBLIC_URL}/api/v1/webhooks/...`.

## Local development (without Docker)

Requirements: Node 22+ (Docker images use Node 26), PostgreSQL 15+, and optionally Redis 7+.

```bash
# API
cd backend
cp .env.example .env                 # set DATABASE_URL, secrets, BOOTSTRAP_ADMIN_*
npm install
npx prisma migrate deploy            # or: npm run db:migrate:dev while changing the schema
npx prisma generate
npm run build && npm run db:seed     # creates the Super Administrator
npm run dev                          # API on http://localhost:3000, Swagger on /api/docs
npm run dev:worker                   # only needed when REDIS_URL is set; otherwise jobs run inside the API

# Optional, development only: realistic sample customers and orders (labelled "Sample data" in the UI)
npm run db:seed:sample               # remove again with: node dist/scripts/seed-sample.js --clear

# Admin panel
cd ../frontend
npm install
npm run dev                          # http://localhost:5173 (proxies /api to :3000)
```

When `REDIS_URL` is empty, queues run in-process with retries, back-off, delays and the same cron schedules. This is fine for development, but jobs waiting in memory are lost on restart. Production must use Redis (Docker Compose does).

## Authentication and security

- Email and password sign-in for the Super Administrator. The account is created only by the environment-driven seed; no credentials are hard-coded.
- Passwords are hashed with Argon2id. Accounts lock after repeated failures (thresholds under **Settings › Security**). Sign-in and reset are rate-limited.
- Short-lived JWT access token (10 min) held in memory only. The refresh token is an opaque, httpOnly, `SameSite=Strict` cookie scoped to `/api/v1/auth`, stored hashed, and rotated on every use. Reusing an old refresh token revokes the whole session.
- Sessions end after the configured inactivity time and can be signed out individually (**Users › Sessions**, **Account**).
- Forgot password sends a single-use, 30-minute link by SMTP. A successful reset signs out all sessions.
- Permission-based guards protect every endpoint. Only the Super Administrator role exists today; the role and permission model is in place for more roles and 2FA later.
- The audit log is append-only and enforced by a database trigger. Every sign-in, change, export, merge, approval and setting change is recorded.
- Integration secrets (WooCommerce keys, WhatsApp token, webhook secrets) are entered in the UI, stored AES-256-GCM encrypted, and never returned to the browser.
- Exports are permission-checked, audited, and downloaded through signed links that expire after a few minutes. Files are deleted after the retention period.
- Data retention runs nightly (03:30 IST) from **Settings › Data retention**. Customers archived longer than the configured period are anonymised: orders are kept, personal fields are removed. This is off by default. Audit entries older than the audit period (default 36 months) are purged; this is the only deletion the audit trigger allows.
- Right to erasure: **Erase personal data** on a customer profile removes personal fields from the profile and from its orders, campaign recipients, notes and import rows. The opt-out suppression entry is kept, so the number is never messaged again.

## Modules

| Module | What it does |
| --- | --- |
| Dashboard | KPIs, sales/orders trend, customers by source and state, recent orders, campaign activity, top products |
| Customers | List with views/filters/bulk actions, profile (orders, campaigns, notes, consent, activity), create/edit with validation, duplicate review and merge |
| Orders | Read-only WooCommerce orders with detail panel, link/create customer for unmatched orders, re-sync |
| Products | Read-only WooCommerce products and variations with sales and season mapping |
| Segments | AND/OR rule builder with live preview, saved segments, seasonal crop calendar |
| Lists | Static and dynamic lists, members, refresh |
| WhatsApp Campaigns | Wizard (audience, template, personalisation, schedule), approval queue, sending through the Cloud API, delivery tracking, results, templates, suppressions and opt-out |
| Reports | Customer, sales (by month, state, category and product) and campaign reports with CSV/Excel export |
| Import / Export | Excel/CSV import wizard (mapping, validation, duplicates, consent), export history, WooCommerce sync log |
| Users | Users, proposed role matrix (read-only for now), sessions, audit log |
| Settings & Integrations | WooCommerce, WhatsApp Cloud API, matching rules, report rules, security, retention, tags and custom fields |

## Integrations: what needs credentials

| Integration | Status without credentials | Needed to go live |
| --- | --- | --- |
| WooCommerce REST API (historical sync, reconciliation, connection test, webhook registration) | Screens and jobs are in place. Calls return "not configured" and nothing pretends to succeed. | Store URL plus a **read-only** REST API key (read/write only if you want the CRM to register webhooks) |
| WooCommerce webhooks | Verified with HMAC-SHA256 (tested with signed test deliveries) | Webhook secret, and a public HTTPS `API_PUBLIC_URL` |
| WhatsApp Cloud API (templates, sending, media, delivery status) | Campaigns can be built and approved. Sending fails honestly ("WhatsApp provider is not connected. Nothing was sent.") and nothing is marked as sent. | Meta Business Account ID, phone number ID, permanent access token, app secret, webhook verify token, approved templates |
| SMTP (password reset) | Reset emails are not sent. In development the link is written to the API log. | SMTP host, port, user, password and from address |

The CRM never writes customer changes back to WooCommerce, and never uses WhatsApp Web automation.

## API documentation and Postman

- Swagger UI: http://localhost:3000/api/docs (development; set `ENABLE_API_DOCS=true` to enable it in production). Raw JSON: `/api/docs-json`.
- Postman: import `postman/Shramik CRM.postman_collection.json` and `postman/Shramik CRM (local).postman_environment.json`. Set `adminEmail` and `adminPassword` in the environment, then run **auth › POST /auth/login**, which stores the access token. To regenerate after API changes, run `cd backend && npm run build && npm run openapi`.

## Tests

```bash
cd backend
npm test                 # unit tests (normalisation, matching, Woo mapping, imports, reports, segments, campaigns)
npm run test:e2e         # API end-to-end tests: needs TEST_DATABASE_URL (database name must end in _test; it is wiped)

cd ../frontend
npm run typecheck
npm run test:e2e         # Playwright browser tests (desktop + mobile viewport)
```

Playwright needs the API running on :3000 and the seeded admin. It reads `E2E_EMAIL` / `E2E_PASSWORD`, or falls back to `BOOTSTRAP_ADMIN_*` in `backend/.env`. It starts Vite itself and uses the installed Google Chrome; to use Playwright's own browser instead, run `npx playwright install chromium` and set `PW_CHANNEL=chromium`.

## Project defaults for open client questions

These defaults follow the requirements document and can be changed in Settings:

- Customer matching: mobile, then email, links automatically. Name plus PIN code goes to duplicate review. Imports fill empty fields only.
- Sales: `completed` and `processing` orders count as sales; refunds are deducted in the refund month.
- Inactive after 180 days without an order. High value from ₹50,000. "New" means the first order is within 30 days.
- Imported contacts start with consent `UNVERIFIED` and are not messaged until consent is verified.
- A Super Administrator may approve their own campaign. Merges cannot be undone (a merge record is kept).
