# yastr — Company Brain & Governed Ontology Layer

> **The operating layer that compiles company operations into deterministic code, property-graph intelligence, and self-improving feedback loops.**

Built in TypeScript across Cloudflare (**Workers, D1, R2, Containers, Tunnels**), embedded **LadybugDB (`@ladybugdb/core`)** + **DuckDB (`@duckdb/node-api`)**, and local **Ollama**, aligned to our published thesis: [Turning Businesses into Deterministic Code](https://yastr.cloud/blog/turning-businesses-into-deterministic-code).

**Live deployment:** [`https://yastr.cloud`](https://yastr.cloud) · **Workspace:** [`https://yastr.cloud/app`](https://yastr.cloud/app) · **Dispatches:** [`https://yastr.cloud/blog`](https://yastr.cloud/blog) · **Remote MCP:** `https://yastr.cloud/api/v1/mcp`

---

## Core Architecture & Invariants (Specs 01–04)

- **SPEC 01 — Compiled Business Ontology (Pillars 1–6):** Raw ERP, accounting (Xero/QBO/Sage), CSV, and operational data compile into typed business objects (`customer`, `supplier`, `product`, `contact`, `account`, `order`, `invoice`, `payment`, `action`) with company-extensible custom properties, zero-`eval` derived AST formulas, declarative triggers, row-level `rep_code` boundaries, and API-boundary `stripHiddenFields()` enforcement.
- **SPEC 02 — Self-Improving Without Silent Mutation:** Every human approval, draft edit, schedule shift, and dismissal feeds both **diffable, backtested Rule Pull Requests** (with one-click rollback) and **Closed-Loop Outcome Dreaming** (nightly 5-operation memory consolidation in LadybugDB + Ollama).
- **SPEC 03 — Entity Resolution & DQ Circuit Breakers First:** Immutable `golden_id` crosswalks + atomic entity merges (`identity_redirects` relinking ledger rows, custom properties, links, and trigger runs). When data-quality gates fail, runs flip to `failed_checks` and **freeze new action generation & dispatch**.
- **SPEC 04 — OLAP / OLTP / Graph Split & Verified Outcomes:**
  - **Cloudflare D1 (OLTP):** ACID approvals, RBAC sessions, API keys, audit trails, and verified £ recovered.
  - **Embedded LadybugDB (Property Graph):** Per-company isolated openCypher graphs (`OntologyNode` / `ONTOLOGY_EDGE`) powering multi-hop traversals (`1..4` hops), `SHORTEST` path discovery, and owner-only read-only openCypher — with automatic D1 BFS fallback if the engine host is offline.
  - **DuckDB / Parquet (OLAP):** Rolling 12-month metrics, payment drift, and batch snapshots.
  - **Local Ollama + LadybugDB Dreaming Memory (`@yastr/memory-mcp`):** Zero-cloud local inference (`gemma4:12b`, `qwen3:14b`, `llama3.1:8b`, `nomic-embed-text`) and persistent episodic → semantic memory consolidation accessible from anywhere via Cloudflare Tunnel or Tailscale.

---

## Monorepo Layout

| Workspace | Package | Purpose |
| --- | --- | --- |
| `packages/ontology` | `@yastr/ontology` | Shared TypeScript types, Zod schemas (10 objects, 9 built-in derived functions, typed actions), zero-`eval` AST formula engine, fuzzy entity resolution, and 4-role RBAC policy engine (`owner`, `credit_control`, `sales_rep`, `admin`). |
| `apps/api` | `@yastr/api` | Cloudflare Worker (Hono + Zod + Drizzle D1 + 15-min Cron triggers): Company Brain Pulse, Action Inbox & Dispatcher, Native CRM/CSV Compiler, Ontology Pillars 1–6, Hybrid LadybugDB/D1 Graph Store, Native Remote MCP Server (`/api/v1/mcp`), Governed Local-AI Copilot & Outcome Dreaming (`/api/v1/copilot/*`), Xero/QBO/Sage & Graph/Gmail OAuth, Team/Auth, Scoped API Keys (with role ceilings & per-key RPM), Audit Log, and Recovery Analytics. |
| `apps/engine` | `@yastr/engine` | Node.js + Docker container hosting **DuckDB** (`@duckdb/node-api`) and embedded **LadybugDB** (`@ladybugdb/core`) with `/internal/graph/{sync,traverse,path,cypher}`, SHA-256 snapshot caching, dual-layer read-only Cypher guardrails, and timing-safe `x-engine-token` authentication. |
| `apps/memory-mcp` | `@yastr/memory-mcp` | Persistent **LadybugDB + Local Ollama** two-step "dreaming" memory graph (`RawEpisode` → nightly 5-op consolidation: `new`, `update`, `extend`, `derive`, `forget`, plus explicit `[]` no-op), wrapped in a thin **stdio & Streamable HTTP MCP server** + authenticated OpenAI-compatible (`/v1/*`) and native Ollama (`/ollama/*`) reverse proxy. |
| `apps/sync-agent` | `@yastr/sync-agent` | Outbound-only ERP sync CLI (`sync:push`) + `day_1` / `day_2` UK wholesale distributor mock snapshot generator. |
| `apps/web` | `@yastr/web` | React + Vite + Tailwind CSS v4 frontend: monochrome Swiss public landing (`/`) & blog (`/blog`, `/research`), plus authenticated **Company Brain (`/app`, `/login`)** with **White-Ground Light Mode & Dark Mode**, theme-aware SVG charts & ontology graphs, **Overview**, **Copilot**, **Ontology Explorer** (Schema, Multi-Hop Traversal, Shortest Path, Query/MCP Playground, LadybugDB Cypher Console, Declarative Triggers), **Inbox**, **Accounts**, **Tasks**, **Rules & Code**, **Analytics**, and 6-tab **Settings**. |

---

## Completed Roadmap

| Milestone | Deliverable | Status |
| --- | --- | --- |
| **MVP + Slices 1–7** | Compiled ontology, D1/Hono API, DuckDB engine, atomic approve lock, Cron dispatch, native CRM/CSV, team invites, Microsoft Graph & Gmail OAuth, Xero/QuickBooks/Sage connectors, scoped API keys, audit logs, recovery analytics | Live |
| **Phases B1–B4** | Company Brain Pulse, Crosswalk & DQ Circuit Breakers + Overrides, Customer Metric History & Payment Drift, Versioned Rules & Governed Rule PRs, Multi-Domain Playbooks (`credit_limit_breach`, `stockout_risk`, `margin_erosion`), Bounded Auto-Pilot & Kill-Switch | Live |
| **Ontology Pillars 1–6** | Storage-agnostic `OntologyGraphStore`, Extensible Custom Properties with RBAC masks, Governed Query/Manifest/Action Execution API, Native Streamable HTTP MCP Server (`/api/v1/mcp`), Zero-`eval` Derived Formula Engine with AST-dependency RBAC leak masking, Declarative Triggers with Cooldowns & Cron execution | Live |
| **P0 & P1 Hardening** | Scheduled dispatcher dispute/DQ checks, unified daily email caps, atomic entity-merge relinking of ontology tables, `canAuthorOntology` (`owner` vs IT `admin`) boundary, paginated ERP sync, trigger cooldowns, least-privilege API key role ceilings & per-key RPM, 90-day read-only audit retention | Live |
| **LadybugDB Property Graph** | Embedded `@ladybugdb/core` in `@yastr/engine`, multi-hop `1..4` traversals, openCypher `SHORTEST` paths, owner-only read-only Cypher console, MCP graph tools, resilient D1 BFS fallback | Live |
| **Local AI + Dreaming Memory MCP** | `@yastr/memory-mcp` persistent `memory.lbug` + Ollama (`nomic-embed-text` + local LLMs), two-step daytime capture / nightly 5-op dreaming, stdio + hardened HTTP gateway (`/mcp`, `/v1/*`, `/ollama/*`), Cloudflare Tunnel (`ai.yastr.cloud` & `engine.yastr.cloud`), Windows logon auto-start & 02:30 AM scheduled dreaming | Live |
| **Light Mode & Built-In Copilot** | White-ground Light Mode with luminous gradients + persisted Light/Dark toggle, theme-aware SVG graphs & charts, built-in RBAC-grounded **yastr Copilot** (`/app`) + automatic **Closed-Loop Outcome Dreaming** on Inbox decisions | Live |

### Upcoming (In Planning)
- **Intent / AI UI ("User states what; system executes"):** Natural-language intent compiler with deterministic dry-run policy/DQ simulation cards and 1-click confirmed execution from `Ctrl+K` or Copilot.
- **Schema-Driven Generative Dashboards:** Prompt-to-`DashboardSpec` builder with 7 typed, server-hydrated widget primitives (`kpi_stat`, `bar_breakdown`, `data_table`, `action_queue`, `graph_view`, `cypher_table`, `memory_brief`), conversational refinement, and D1 persistence.

---

## Run Locally End-to-End

1. **Install dependencies, build all workspaces, migrate & seed local D1:**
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

3. **Start the DuckDB + LadybugDB Engine (Terminal 1) and Worker + Static UI (Terminal 2):**
   ```bash
   # Terminal 1 — DuckDB + LadybugDB engine (port 8080)
   npm run dev:engine

   # Terminal 2 — Cloudflare Worker API + built React UI (port 8787)
   npm run dev:api
   ```
   *(Optional Terminal 3 for Vite HMR on port 5173: `npm run dev:web`)*

4. **Sign in at `http://127.0.0.1:8787/app`:**
   - Local seeded accounts (password `yastr-dev-password`): `owner@thames.test`, `admin@thames.test`, `credit@thames.test`, `alice@thames.test` (`REP_A`), `bob@thames.test` (`REP_B`), `owner@north.test`.
   - Seeded `.test` demo accounts are disabled (`active = 0`) on production `yastr.cloud`.

---

## Local PC AI + Dreaming Memory MCP & Remote Tunnel

See [apps/memory-mcp/README.md](apps/memory-mcp/README.md) for full details. Quick commands:

```powershell
# 1. Generate private Bearer & Engine tokens (~/.yastr-memory/gateway.env)
npm run memory:remote:init

# 2. Log raw chats/documents during the day
npm run memory:log -- --source chat --title "Decision" "We chose LadybugDB + Ollama for local memory."
npm run memory:log -- --source doc --file README.md

# 3. Run nightly 5-op dreaming consolidation (preview with --dry-run)
npm run memory:dream -- --dry-run
npm run memory:dream -- --model gemma4:12b

# 4. Search active memories with 1-hop graph lineage
npm run memory:search -- "LadybugDB"

# 5. Print local stdio MCP config JSON (Claude Code / Cursor / Antigravity)
node apps/memory-mcp/dist/cli.js mcp-config

# 6. Start Local AI Gateway (:4141) + LadybugDB Engine (:8080), or install Windows auto-start + 02:30 AM dreaming
powershell -ExecutionPolicy Bypass -File scripts\start-local-ai-gateway.ps1
powershell -ExecutionPolicy Bypass -File scripts\start-local-ai-gateway.ps1 -InstallTasks
```

### Production Cloudflare Worker Secrets (`--env free`)

```bash
# Core security & tunnel bridge secrets
npx wrangler secret put TOKEN_ENCRYPTION_KEY --env free --config apps/api/wrangler.toml
npx wrangler secret put ALLOWED_ORIGINS --env free --config apps/api/wrangler.toml
npx wrangler secret put TURNSTILE_SECRET_KEY --env free --config apps/api/wrangler.toml
npx wrangler secret put ENGINE_INTERNAL_TOKEN --env free --config apps/api/wrangler.toml  # Bridges yastr.cloud -> engine.yastr.cloud
npx wrangler secret put LOCAL_AI_TOKEN --env free --config apps/api/wrangler.toml         # Bridges yastr.cloud -> ai.yastr.cloud

# Optional live OAuth & notification secrets
# Microsoft 365 (Graph): MS_OAUTH_CLIENT_ID, MS_OAUTH_CLIENT_SECRET, MS_OAUTH_TENANT_ID
# Google Workspace (Gmail): GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET
# Accounting/ERP: XERO_CLIENT_ID, XERO_CLIENT_SECRET, QBO_CLIENT_ID, QBO_CLIENT_SECRET, SAGE_CLIENT_ID, SAGE_CLIENT_SECRET
# Waitlist alerts: WAITLIST_WEBHOOK_URL
```

### Outbound ERP Sync (`sync-agent push`)

Mint a `sync:write` API key in **Settings → Workspace & API Keys**, then push local CSV or Parquet extracts from any on-prem ERP server:

```bash
export YASTR_API_URL="https://yastr.cloud"
export YASTR_API_KEY="yst_..."

npm run sync:push -- --dir ./erp-extracts --as-of 2026-12-30 --dry-run
npm run sync:push -- --dir ./erp-extracts --as-of 2026-12-30
```

---

## Verification & Deployment

```bash
npm run build       # Builds @yastr/ontology, @yastr/engine, @yastr/memory-mcp, @yastr/web
npm run typecheck   # Typechecks all 6 workspaces
npm test            # Runs all 39 Vitest test suites (141 tests)
```

Pushes to `main` trigger `.github/workflows/deploy.yml` (typecheck, tests, remote D1 migrations, and Worker + static asset deploy to `yastr.cloud`). Manual deploy:

```bash
npx wrangler d1 migrations apply yastr-db --remote --env free --config apps/api/wrangler.toml
npx wrangler deploy --env free --config apps/api/wrangler.toml
```
