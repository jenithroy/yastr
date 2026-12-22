import { resolve } from 'node:path';
import {
  buildNorthSnapshot,
  buildThamesSnapshot,
  writeSnapshotToLocalDir,
  type SnapshotWave,
} from './mock-generator.js';
import { pushRawSnapshot } from './upload.js';

function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function printUsage() {
  console.log(`yastr sync-agent CLI

Usage:
  sync-agent generate [--company comp_thames] [--wave day_1|day_2] [--run-id <id>] [--storage-root <dir>]
  sync-agent push --dir <raw_dir> [--run-id <id>] [--as-of YYYY-MM-DD] [--url <api_url>] [--api-key <yst_...>] [--format csv|parquet] [--dry-run] [--skip-complete]

Environment variables (used when flags are omitted):
  YASTR_API_URL   Base URL of your yastr deployment (default: https://yastr.cloud)
  YASTR_API_KEY   Scoped Bearer API key (yst_...) with sync:write scope`);
}

async function main() {
  const command = process.argv[2] ?? 'generate';

  if (command === '--help' || command === '-h' || command === 'help') {
    printUsage();
    return;
  }

  if (command === 'generate') {
    const company = getArg('--company', 'comp_thames')!;
    const wave = (getArg('--wave', 'day_1') ?? 'day_1') as SnapshotWave;
    const runId = getArg('--run-id', `run_${company}_${wave}`)!;
    const storageRoot = resolve(getArg('--storage-root', resolve(process.cwd(), '../../.local-r2'))!);

    const snapshot =
      company === 'comp_north' ? buildNorthSnapshot() : buildThamesSnapshot(wave);
    const outDir = writeSnapshotToLocalDir(storageRoot, company, runId, snapshot.tables);
    console.log(
      JSON.stringify(
        {
          ok: true,
          company_id: company,
          wave,
          run_id: runId,
          as_of_date: snapshot.asOfDate,
          raw_dir: outDir,
          table_counts: Object.fromEntries(
            Object.entries(snapshot.tables).map(([k, v]) => [k, v.length]),
          ),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'push') {
    const rawDir = getArg('--dir');
    if (!rawDir) {
      console.error('Error: --dir <raw_dir> is required for `sync-agent push`');
      printUsage();
      process.exit(1);
    }

    const apiBaseUrl = getArg('--url', process.env.YASTR_API_URL ?? 'https://yastr.cloud')!;
    const apiKey = getArg('--api-key', process.env.YASTR_API_KEY ?? '')!;
    const today = new Date().toISOString().slice(0, 10);
    const asOfDate = getArg('--as-of', today)!;
    const defaultRunId = `run_${today.replace(/-/g, '')}_${Date.now().toString(36)}`;
    const runId = getArg('--run-id', defaultRunId)!;
    const fmtArg = getArg('--format');
    const preferredFormat = fmtArg === 'csv' || fmtArg === 'parquet' ? fmtArg : undefined;
    const dryRun = hasFlag('--dry-run');
    const skipComplete = hasFlag('--skip-complete');

    const result = await pushRawSnapshot({
      apiBaseUrl,
      apiKey,
      localRawDir: resolve(rawDir),
      runId,
      asOfDate,
      preferredFormat,
      dryRun,
      skipComplete,
    });

    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
