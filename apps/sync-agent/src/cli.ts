import { resolve } from 'node:path';
import {
  buildNorthSnapshot,
  buildThamesSnapshot,
  writeSnapshotToLocalDir,
  type SnapshotWave,
} from './mock-generator.js';

function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

const command = process.argv[2] ?? 'generate';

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
} else {
  console.error(`Unknown command: ${command}`);
  process.exit(1);
}
