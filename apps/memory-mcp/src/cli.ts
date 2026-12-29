import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDreamCycle } from './dreamer.js';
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

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  const dbPath = typeof flags.db === 'string' ? flags.db : defaultMemoryDbPath();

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
        '  mcp-config                                                          Print ready-to-paste MCP config JSON',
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
