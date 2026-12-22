# yastr — Company Brain

> **The operating layer that compiles company operations into deterministic code and autonomous feedback loops.**

Built in TypeScript on Cloudflare (Workers, D1, R2, Containers + native DuckDB), aligned to the published thesis: [Turning Businesses into Deterministic Code](https://yastr.cloud/blog/turning-businesses-into-deterministic-code).

## Core Invariants (Specs 01–04)

- **SPEC 01 — Compiled Business Ontology**: Raw ERP, accounting (Xero/QBO/Sage), CSV, and operational data compile into typed business objects with row-level `rep_code` boundaries and API-boundary field stripping.
- **SPEC 02 — Self-Improving Without Silent Mutation**: Every human edit, schedule shift, and dismissal is telemetry for **diffable, backtested Rule Pull Requests** with one-click rollback (Phase B3).
- **SPEC 03 — Entity Resolution & DQ Circuit Breakers First**: Immutable `golden_id` crosswalks + explicit merge redirects. If data-quality gates fail, the run flips to `failed_checks` and **freezes new action generation**.
- **SPEC 04 — OLAP / OLTP Split & Verified Outcomes**: DuckDB/Parquet computes heavy rolling metrics; Cloudflare D1 governs ACID approvals, audit logs, and **verified £ recovered**.

## Monorepo Layout

- `packages/ontology` — Shared TypeScript types, Zod schemas (10 objects, 9 derived functions, typed actions), and 4-role RBAC policy / field-stripping engine (`owner`, `credit_control`, `sales_rep`, `admin`).
- `apps/api` — Cloudflare Worker (Hono + Zod + Drizzle D1 + Cron triggers + `EngineContainer` DO):
  - **Company Brain Pulse** (`/api/v1/brain/pulse`) — 5-stage compiler pipeline health, £ pulse KPIs, loop telemetry, priority decisions, and live operational lineage feed.
  - **Action Inbox & Dispatcher** (`/api/v1/actions/*`) — Atomic approve lock, edit/dismiss/schedule, Cron auto-dispatch with exponential retry backoff (capped at 3 attempts).
  - **Native CRM, CSV Import & Compiler** (`/api/v1/crm/*`) — Unified ERP + native accounts, contacts, orders, invoices, payments, tasks, idempotent CSV importers, configurable playbook rules/templates, dry-run preview, and closed-loop £ recovery tracking.
  - **Crosswalk & DQ Circuit Breakers** (`/api/v1/ontology/*`) — Cross-system `golden_id` resolution, duplicate detection, explicit `identity_redirects` merges (preserving historical outcomes), and `no_orphan_invoices` / `no_negative_balances` / `no_catastrophic_drop` gates.
  - **Live Accounting Connectors** (`/api/v1/integrations/accounting/*`) — OAuth 2.0 + AES-GCM encrypted refresh tokens for **Xero**, **QuickBooks Online**, and **Sage Business Cloud** with Cron auto-sync.
  - **Per-Tenant Email Delivery** (`/api/v1/integrations/email/*`) — OAuth 2.0 **Microsoft 365 (Graph)** & **Google Workspace (Gmail)** with automatic token refresh, `dry_run` fallback, and delivery logs.
  - **Team, Auth & Workspace** (`/api/v1/team/*`, `/api/v1/auth/*`, `/api/v1/company/settings`) — Hashed one-time invites, immediate session revocation on deactivation, password change/reset, gated registration, and Cron auth hygiene.
  - **Sync Ingestion, Audit & Analytics** (`/api/v1/ops/api-keys`, `/api/v1/sync/*`, `/api/v1/audit`, `/api/v1/analytics/recovery`) — Scoped `yst_...` Bearer API keys, R2 uploads, cursor-paginated append-only audit logs, recovery breakdowns, `X-Request-Id`, and CSRF Origin checks.
- `apps/engine` — Cloudflare Container (`Dockerfile` + Node/TS + `@duckdb/node-api` + versioned `.sql` transforms, DQ checks, deterministic crosswalk & playbooks).
- `apps/sync-agent` — Outbound-only ERP sync CLI + `day_1` / `day_2` UK wholesale distributor mock snapshot generator.
- `apps/web` — React + Vite + Tailwind CSS frontend:
  - **Public site**: Landing page (`/`), Blog & Research (`/blog`, `/research`), and Turnstile-protected Waitlist.
  - **Authenticated Company Brain (`/app`, `/login`)**: **Brain** command cockpit, **Inbox**, **Accounts**, **Tasks**, **Rules & Imports** (CSV importer, Crosswalk & DQ Gates, rule/template editor, dry-run preview), **Analytics**, and 6-tab **Settings** (**Team & Invites**, **Accounting / ERP**, **Email Delivery**, **Workspace & API Keys**, **Audit Log**, **Health & Security**).

## Completed Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| **MVP + Slices 1–2** | Ontology, D1/Hono API, DuckDB engine, atomic approve lock, Cron dispatch, native CRM/ledger, CSV importer | Live |
| **Slice 3** | Configurable playbook rules, email templates, dry-run compile, closed-loop native payment/order £ recovery | Live |
| **Slice 4** | Multi-tenant team invites, user deactivation + session revocation, password lifecycle, Cron auth hygiene | Live |
| **Slice 5** | Per-tenant Microsoft Graph & Gmail OAuth (AES-GCM encrypted), token refresh, delivery logs, retry backoff | Live |
| **Slice 6** | Scoped API keys, R2 sync-agent ingestion, cursor-paginated audit logs, recovery analytics, CSRF/request-ID hardening | Live |
| **Slice 7** | Live accounting/ERP connectors (**Xero**, **QuickBooks Online**, **Sage Business Cloud**) + Cron auto-sync | Live |
| **Control Plane UI** | Editable Rules, Recovery Analytics, 6-tab Settings console, Accept Invite / Reset Password on `/login` | Live |
| **Phase B1** | **Company Brain Command Surface** (`/api/v1/brain/pulse` + `BrainDashboardPage`) | Live |
| **Phase B2 (SPEC 03)** | **Crosswalk Console, DQ Circuit Breakers, Overrides & Alerts** (`resolveGoldenCustomerId`, `runNativeDqGates`, `/ontology/merge`, `/alerts`) | Live |
| **Phase B3 (SPEC 02)** | **Customer Metric History, Payment Drift, Versioned Rule Releases & Governed Rule PRs** (`customer_metric_snapshots`, `rule_versions`, `rule_pull_requests`, `RulePrPanel`) | Live |
| **Phase B4 (SPEC 01 & 04)** | **Multi-Domain Playbooks (`credit_limit_breach`, `stockout_risk`, `margin_erosion`) & Bounded Auto-Pilot Guardrails** (`autonomy-engine.ts`, global kill-switch, native Catalog) | Live |
| **Sync-Agent Push CLI** | Outbound-only `sync-agent push` CLI uploading local ERP CSV/Parquet extracts via scoped `yst_...` Bearer keys | Live |

## Production Cutover Checklist

Before onboarding live customer tenants onto `yastr.cloud`, set the required production Cloudflare Worker secrets (`--env free --config apps/api/wrangler.toml`):

```bash
# Required core security secrets
npx wrangler secret put TOKEN_ENCRYPTION_KEY --env free --config apps/api/wrangler.toml   # 32-byte base64 AES-GCM key
npx wrangler secret put ALLOWED_ORIGINS --env free --config apps/api/wrangler.toml        # https://yastr.cloud,https://www.yastr.cloud
npx wrangler secret put TURNSTILE_SECRET_KEY --env free --config apps/api/wrangler.toml   # Already configured for waitlist

# Optional OAuth integrations (set only the providers you enable)
# Microsoft 365 (Graph): GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET
# Google Workspace (Gmail): GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET
# Accounting/ERP: XERO_CLIENT_ID, XERO_CLIENT_SECRET, QBO_CLIENT_ID, QBO_CLIENT_SECRET, SAGE_CLIENT_ID, SAGE_CLIENT_SECRET
# Waitlist notifications: WAITLIST_WEBHOOK_URL
```

### Outbound ERP Sync (`sync-agent push`)

Mint a `sync:write` API key in **Settings → Workspace & API Keys**, then push local CSV or Parquet extracts from any on-prem ERP server (zero inbound firewall ports required):

```bash
export YASTR_API_URL="https://yastr.cloud"
export YASTR_API_KEY="yst_..."

# Preview discovered tables first
npm run sync:push -- --dir ./erp-extracts --as-of 2026-12-22 --dry-run

# Upload all recognised ERP tables and trigger pipeline compilation
npm run sync:push -- --dir ./erp-extracts --as-of 2026-12-22
```

## Run Locally End-to-End

1. **Install dependencies, build, migrate & seed local D1:**
   ```bash
   npm install
   npm run build
   npm run db:migrate:local
   npm run db:seed:local
   ```

2. **Generate mock `day_1` ERP snapshots (into `.local-r2/`):**
   ```bash
   npm run sync:day1
   npm run sync:north
   ```

3. **Start the DuckDB Engine (Terminal 1) and Worker + Static UI (Terminal 2):**
   ```bash
   # Terminal 1 (port 8080)
   npm run dev:engine

   # Terminal 2 (port 8787 — serves /api/v1 and built React UI)
   npm run dev:api
   ```
   *(Optional Terminal 3 for Vite HMR on port 5173: `npm run dev:web`)*

4. **Sign in at `http://127.0.0.1:8787/app`:**
   - Local seeded accounts (password `yastr-dev-password`): `owner@thames.test`, `admin@thames.test`, `credit@thames.test`, `alice@thames.test` (`REP_A`), `bob@thames.test` (`REP_B`), `owner@north.test`.
   - Note: Seeded demo users are deactivated (`active = 0`) on production `yastr.cloud`.

## Verification

```bash
npm run typecheck
npm run build
npm test
```

## Deploy

Pushes to `main` run `.github/workflows/deploy.yml` (typecheck, tests, remote D1 migrations, and Worker + static asset deploy to `yastr.cloud`). Manual deploy:

```bash
npx wrangler d1 migrations apply yastr-db --remote --env free --config apps/api/wrangler.toml
npx wrangler deploy --env free --config apps/api/wrangler.toml
```
