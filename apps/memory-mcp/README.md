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

Or run the **Streamable HTTP MCP server** on `http://127.0.0.1:4141/mcp`:

```bash
npm run memory:mcp:http
```

## Schedule Nightly Dreaming (Windows Task Scheduler)

```powershell
schtasks /Create /TN "YastrNightlyDream" /SC DAILY /ST 02:30 /TR "cmd /c cd /d D:\yastr && npm run memory:dream"
```
