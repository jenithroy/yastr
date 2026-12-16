# yastr MVP

Governed operations ontology, deterministic £-denominated playbooks, and human-in-the-loop Inbox built in TypeScript on Cloudflare (Workers, D1, R2, Containers + native DuckDB).

## Monorepo Layout

- `packages/ontology` — Shared TypeScript types, Zod schemas (10 objects, 9 derived functions, typed actions), and RBAC policy / field-stripping engine
- `apps/api` — Cloudflare Worker (Hono + Zod + Drizzle D1 + `EngineContainer` DO + dry-run/Graph/Gmail email effects)
- `apps/engine` — Cloudflare Container (`Dockerfile` + Node/TS + `@duckdb/node-api` + versioned `.sql` transforms, DQ checks, deterministic crosswalk & playbooks)
- `apps/sync-agent` — Outbound-only ERP sync CLI + `day_1` / `day_2` UK wholesale distributor mock snapshot generator
- `apps/web` — React + Vite + Tailwind CSS + shadcn/ui frontend (2 screens: **Action Inbox** & **Customer Profile**)

## Run Locally End-to-End

1. **Install dependencies, migrate & seed local D1:**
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

   # Terminal 2 (port 8787 — serves both /api/v1 and built React UI)
   npm run dev:api
   ```
   *(Optional Terminal 3 for Vite HMR on port 5173: `npm run dev:web`)*

4. **Sign in & run the full `day_1 -> approve -> day_2` £-recovery loop:**
   - Open `http://127.0.0.1:8787` and sign in as `owner@thames.test` / `yastr-dev-password` (or `credit@thames.test`, `alice@thames.test`, `bob@thames.test`, `admin@thames.test`).
   - Trigger `run_thames_day1` (`POST /api/v1/runs/trigger` with `{ "run_id": "run_thames_day1", "as_of_date": "2026-12-16" }`), approve the Oakwood overdue invoice email and Windsor dormant account email in the Inbox (dry-run mode), then run `npm run sync:day2` and trigger `run_thames_day2` (`as_of_date: "2026-12-17"`) to see **£7,350.00 verified recovered** in the Inbox.

## Verification

```bash
npm run typecheck
npm test
```
