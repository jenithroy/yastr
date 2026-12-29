# `@yastr/memory-mcp` — Local LadybugDB + Ollama Dreaming Memory MCP

Zero-cloud personal & engineering memory graph powered by **embedded LadybugDB (`@ladybugdb/core`)** + **local Ollama** (`nomic-embed-text` + `llama3.1:8b` / `gemma4:12b` / `qwen3:14b`), wrapped in a thin **MCP server** (stdio & Streamable HTTP) so every coding tool and custom agent shares the same local memory.

## Two-Step Architecture

1. **Daytime Capture (`memory_log` / `npm run memory:log`)**:
   - Appends raw chats, notes, and markdown documents as undreamed `RawEpisode` nodes in LadybugDB (`dreamed = false`) with zero LLM latency.
2. **Nightly "Dreaming" Consolidation (`memory_dream` / `npm run memory:dream`)**:
   - Splits each pending `RawEpisode` into overlapping chunks.
   - Embeds each chunk via Ollama (`nomic-embed-text`) and pulls the **top-10 most similar active memories** from LadybugDB.
   - Prompts your local Ollama model with Ollama Structured Outputs (`format: jsonSchema`) to emit strict JSON using only the **5 operations**:
     - `new` — store a durable fact, decision, preference, procedure, or entity
     - `update` — supersede an outdated/contradicted active memory (creates a `SUPERSEDES` edge, preserving history)
     - `extend` — enrich an active memory in place and refresh its embedding
     - `derive` — synthesize a higher-order `insight` linked via `DERIVED_FROM` edges
     - `forget` — soft-retire an obsolete memory with a reason
     - `[]` (no-op) — explicitly encouraged whenever a chunk has no durable signal or is already captured

## Quick Start

```bash
# Build once (produces apps/memory-mcp/dist/stdio.js)
npm run build --workspace=@yastr/memory-mcp

# 1. Log raw chats/docs during the day
npm run memory:log -- --source chat --title "Graph DB choice" "We moved to embedded LadybugDB + Ollama."
npm run memory:log -- --source doc --file README.md

# 2. Preview or run nightly dreaming consolidation
npm run memory:dream -- --dry-run
npm run memory:dream -- --model gemma4:12b

# 3. Search consolidated active memories (semantic + lexical + 1-hop lineage)
npm run memory:search -- "LadybugDB"

# 4. Print ready-to-paste MCP config JSON
node apps/memory-mcp/dist/cli.js mcp-config
```

## Connect to Coding Tools (Claude Code, Cursor, Antigravity)

Add the stdio MCP server (or run `node apps/memory-mcp/dist/cli.js mcp-config` to generate exact paths):

```json
{
  "mcpServers": {
    "yastr-memory": {
      "command": "node",
      "args": ["D:/yastr/apps/memory-mcp/dist/stdio.js"],
      "env": {
        "MEMORY_DB_PATH": "C:/Users/MCS MEDIA/.yastr-memory/memory.lbug",
        "OLLAMA_URL": "http://127.0.0.1:11434",
        "OLLAMA_CHAT_MODEL": "llama3.1:8b",
        "OLLAMA_EMBED_MODEL": "nomic-embed-text"
      }
    }
  }
}
```

## Use This PC's Local AI & Memory From Anywhere

The hardened HTTP gateway (`apps/memory-mcp/src/http.ts`) exposes **three authenticated endpoints** on one port (`4141`), protected by a timing-safe Bearer token (`MEMORY_MCP_TOKEN`), per-IP rate limiting, CORS, and fail-closed non-loopback guards:

- `POST /mcp` — **LadybugDB + Ollama Dreaming Memory MCP** (Streamable HTTP JSON-RPC 2.0)
- `ALL /v1/*` — **OpenAI-compatible Local AI API** (`/v1/chat/completions`, `/v1/models`, `/v1/embeddings`) backed by this PC's Ollama (`gemma4:12b`, `qwen3:14b`, `llama3.1:8b`, `nomic-embed-text`) with full token streaming
- `ALL /ollama/*` — **Native Ollama API** (`/ollama/api/chat`, `/ollama/api/embed`, `/ollama/api/tags`)

### 1. Generate Token & Start the Gateway

```powershell
npm run build --workspace=@yastr/memory-mcp
npm run memory:remote:init
npm run memory:gateway
```

Credentials are stored locally at `%USERPROFILE%\.yastr-memory\gateway.env` (never committed to git).

### 2. Expose Securely (Choose One or Both)

- **Option A — Private HTTPS across all your devices via Tailscale (already installed on this PC):**
  ```powershell
  tailscale serve --bg 4141
  ```
  Every device on your tailnet (laptop, second PC, phone) can immediately reach:
  - MCP: `https://<your-pc>.tail<id>.ts.net/mcp`
  - OpenAI-compatible Local AI: `https://<your-pc>.tail<id>.ts.net/v1`
  - Direct Tailscale IP (without HTTPS Serve): `http://<tailscale-ip>:4141/mcp`

- **Option B — Public HTTPS from ANY device without Tailscale (Cloudflare Tunnel on `ai.yastr.cloud`):**
  ```powershell
  winget install Cloudflare.cloudflared
  cloudflared tunnel login
  cloudflared tunnel create yastr-local-ai
  cloudflared tunnel route dns yastr-local-ai ai.yastr.cloud
  cloudflared tunnel run --url http://127.0.0.1:4141 yastr-local-ai
  ```
  Now any device or agent anywhere in the world (and even `https://yastr.cloud` Cloudflare Workers) can call `https://ai.yastr.cloud/mcp` and `https://ai.yastr.cloud/v1` using `Authorization: Bearer <MEMORY_MCP_TOKEN>`.

## Auto-Start on Boot + Nightly Dreaming (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-local-ai-gateway.ps1 -InstallTasks
```

This registers both Windows Scheduled Tasks:
- `YastrLocalAIGateway` — starts the authenticated Local AI + Memory MCP Gateway at logon
- `YastrNightlyDream` — runs `npm run memory:dream` every night at `02:30`
