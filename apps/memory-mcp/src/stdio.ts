import readline from 'node:readline';
import { createMemoryMcpHandler } from './mcp.js';
import { OllamaClient } from './ollama.js';
import { LadybugMemoryStore } from './store.js';

/**
 * Thin stdio MCP server (newline-delimited JSON-RPC 2.0 on stdin/stdout).
 * Compatible with Claude Code, Cursor, Antigravity, Windsurf, Cline, and custom MCP hosts.
 * Never logs to stdout (diagnostics go strictly to stderr).
 */
async function main() {
  const store = new LadybugMemoryStore();
  await store.init();
  const llm = new OllamaClient();
  const handleMessage = createMemoryMcpHandler(store, llm);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const response = await handleMessage(msg);
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (err) {
      const errorResp = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
      process.stdout.write(`${JSON.stringify(errorResp)}\n`);
    }
  });

  const shutdown = async () => {
    rl.close();
    await store.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  rl.on('close', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`yastr-memory-mcp fatal error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
