import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDreamCycle } from './dreamer.js';
import { loadGatewayEnvFile } from './http.js';
import { OllamaClient } from './ollama.js';
import { defaultMemoryDbPath, LadybugMemoryStore } from './store.js';

function parseFlags(argv: string[]): { flags: Record<string, string | boolean>; positional: string[] } {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function detectTailscaleInfo(): { ip: string | null; dnsName: string | null } {
  try {
    const out = execFileSync('tailscale', ['status', '--json'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(out) as {
      TailscaleIPs?: string[];
      Self?: { DNSName?: string };
    };
    const ipv4 = (parsed.TailscaleIPs ?? []).find((ip) => !ip.includes(':')) ?? null;
    const dns = parsed.Self?.DNSName ? parsed.Self.DNSName.replace(/\.$/, '') : null;
    return { ip: ipv4, dnsName: dns };
  } catch {
    return { ip: null, dnsName: null };
  }
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  loadGatewayEnvFile();
  const dbPath = typeof flags.db === 'string' ? flags.db : defaultMemoryDbPath();

  if (command === 'remote-init') {
    const envPath = path.join(os.homedir(), '.yastr-memory', 'gateway.env');
    fs.mkdirSync(path.dirname(envPath), { recursive: true });
    let token = process.env.MEMORY_MCP_TOKEN?.trim() || '';
    let engineToken = process.env.ENGINE_INTERNAL_TOKEN?.trim() || '';
    let createdNew = false;

    if (!fs.existsSync(envPath) || flags.rotate === true || token.length < 24 || engineToken.length < 24) {
      if (!token || flags.rotate === true || token.length < 24) {
        token = `ymcp_${randomBytes(24).toString('hex')}`;
        createdNew = true;
      }
      if (!engineToken || flags.rotate === true || engineToken.length < 24) {
        engineToken = `yeng_${randomBytes(24).toString('hex')}`;
        createdNew = true;
      }
      const lines = [
        '# yastr Local AI + LadybugDB Engine & Memory MCP Gateway configuration',
        '# Keep this file private — anyone with these tokens can query your local AI & graph engine.',
        `MEMORY_MCP_TOKEN=${token}`,
        `ENGINE_INTERNAL_TOKEN=${engineToken}`,
        `MEMORY_MCP_HOST=${typeof flags.host === 'string' ? flags.host : '0.0.0.0'}`,
        `MEMORY_MCP_PORT=${typeof flags.port === 'string' ? flags.port : '4141'}`,
        `ENGINE_HOST=${process.env.ENGINE_HOST ?? '127.0.0.1'}`,
        `ENGINE_PORT=${process.env.ENGINE_PORT ?? '8080'}`,
        `MEMORY_DB_PATH=${dbPath}`,
        `OLLAMA_URL=${process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'}`,
        `OLLAMA_CHAT_MODEL=${process.env.OLLAMA_CHAT_MODEL ?? 'llama3.1:8b'}`,
        `OLLAMA_EMBED_MODEL=${process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text'}`,
        'MEMORY_MCP_RPM=120',
      ];
      fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
    }

    const port = process.env.MEMORY_MCP_PORT ?? '4141';
    const ts = detectTailscaleInfo();
    const tailscaleHttpBase = ts.ip ? `http://${ts.ip}:${port}` : `http://<TAILSCALE_IP>:${port}`;
    const tailscaleHttpsBase = ts.dnsName ? `https://${ts.dnsName}` : 'https://<YOUR_TAILSCALE_DNS>';

    console.log(
      JSON.stringify(
        {
          env_file: envPath,
          token_status: createdNew ? 'generated_new' : 'existing_loaded',
          token_preview: `${token.slice(0, 10)}...${token.slice(-4)}`,
          tailscale: ts,
          endpoints: {
            tailscale_direct_mcp: `${tailscaleHttpBase}/mcp`,
            tailscale_direct_openai: `${tailscaleHttpBase}/v1`,
            tailscale_direct_ollama: `${tailscaleHttpBase}/ollama`,
            tailscale_serve_https_mcp: `${tailscaleHttpsBase}/mcp`,
            cloudflare_tunnel_mcp: 'https://ai.yastr.cloud/mcp',
            cloudflare_tunnel_openai: 'https://ai.yastr.cloud/v1',
          },
          remote_mcp_client_config: {
            mcpServers: {
              'yastr-memory-remote': {
                type: 'http',
                url: `${tailscaleHttpsBase}/mcp`,
                headers: {
                  Authorization: `Bearer ${token}`,
                },
              },
            },
          },
          next_steps: [
            '1. Start gateway: npm run memory:gateway',
            '2. Private HTTPS on all your Tailscale devices: tailscale serve --bg 4141',
            '3. Or public HTTPS from ANY device without Tailscale: cloudflared tunnel --url http://127.0.0.1:4141 (or named tunnel on ai.yastr.cloud)',
          ],
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'mcp-config') {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const distStdio = path.resolve(thisDir, '../dist/stdio.js');
    const config = {
      mcpServers: {
        'yastr-memory': {
          command: 'node',
          args: [distStdio],
          env: {
            MEMORY_DB_PATH: dbPath,
            OLLAMA_URL: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
            OLLAMA_CHAT_MODEL: process.env.OLLAMA_CHAT_MODEL ?? 'llama3.1:8b',
            OLLAMA_EMBED_MODEL: process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text',
          },
        },
      },
    };
    console.log(JSON.stringify(config, null, 2));
    return;
  }

  const store = new LadybugMemoryStore(dbPath);
  const llm = new OllamaClient({
    chatModel: typeof flags.model === 'string' ? flags.model : undefined,
    embedModel: typeof flags['embed-model'] === 'string' ? flags['embed-model'] : undefined,
  });

  try {
    if (command === 'log') {
      const filePath = typeof flags.file === 'string' ? flags.file : null;
      const source = typeof flags.source === 'string' ? flags.source : filePath ? 'doc' : 'chat';
      const title =
        typeof flags.title === 'string'
          ? flags.title
          : filePath
            ? path.basename(filePath)
            : undefined;
      let content = '';
      if (filePath) {
        content = fs.readFileSync(path.resolve(filePath), 'utf8');
      } else if (typeof flags.text === 'string') {
        content = flags.text;
      } else if (positional.length > 0) {
        content = positional.join(' ');
      } else {
        content = await readStdinIfPiped();
      }
      if (!content.trim()) {
        console.error('Usage: memory log --source chat --title "..." "your text" | --file path.md');
        process.exit(1);
      }
      const episode = await store.logRawEpisode({ source, title, content });
      console.log(JSON.stringify({ logged: true, episode }, null, 2));
      return;
    }

    if (command === 'dream') {
      const limit = typeof flags.limit === 'string' ? Number.parseInt(flags.limit, 10) : 25;
      const topK = typeof flags['top-k'] === 'string' ? Number.parseInt(flags['top-k'], 10) : 10;
      const dryRun = flags['dry-run'] === true;

      const health = await llm.health();
      if (!health.reachable) {
        console.error(`Ollama is not reachable at ${health.url}: ${health.error ?? 'connection failed'}`);
        process.exit(1);
      }

      const report = await runDreamCycle(store, llm, {
        limit: Number.isFinite(limit) ? limit : 25,
        top_k: Number.isFinite(topK) ? topK : 10,
        dry_run: dryRun,
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    if (command === 'search') {
      const query = positional.join(' ').trim();
      if (!query) {
        console.error('Usage: memory search "your recall query" [--top-k 10]');
        process.exit(1);
      }
      const topK = typeof flags['top-k'] === 'string' ? Number.parseInt(flags['top-k'], 10) : 10;
      let queryEmbedding: number[] = [];
      try {
        queryEmbedding = await llm.embed(query);
      } catch {
        queryEmbedding = [];
      }
      const hits = await store.searchActiveMemories({
        query,
        query_embedding: queryEmbedding,
        top_k: Number.isFinite(topK) ? topK : 10,
        expand_hops: 1,
      });
      console.log(JSON.stringify({ query, used_embeddings: queryEmbedding.length > 0, items: hits }, null, 2));
      return;
    }

    if (command === 'stats') {
      const [stats, ollama] = await Promise.all([store.getStats(), llm.health()]);
      console.log(JSON.stringify({ ...stats, ollama }, null, 2));
      return;
    }

    console.log(
      [
        'yastr local memory (LadybugDB + Ollama + Two-Step Dreaming + MCP)',
        '',
        'Commands:',
        '  log [--source chat|doc] [--title "..."] [--file path.md] ["text"]   Log raw episode during the day',
        '  dream [--dry-run] [--limit 25] [--top-k 10] [--model llama3.1:8b]   Run nightly 5-op consolidation',
        '  search "query" [--top-k 10]                                         Hybrid semantic + lexical recall',
        '  stats                                                               Show graph & Ollama health',
        '  mcp-config                                                          Print local stdio MCP config JSON',
        '  remote-init [--rotate]                                              Generate Bearer token & remote access config',
      ].join('\n'),
    );
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
