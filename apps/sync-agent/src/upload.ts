import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const ALLOWED_ERP_TABLES = [
  'accounts',
  'contacts',
  'reps',
  'suppliers',
  'products',
  'orders',
  'order_lines',
  'invoices',
  'payments',
] as const;

export type AllowedErpTable = (typeof ALLOWED_ERP_TABLES)[number];

const ALLOWED_SET = new Set<string>(ALLOWED_ERP_TABLES);

export interface DiscoveredTableFile {
  table: AllowedErpTable;
  format: 'csv' | 'parquet';
  fileName: string;
  filePath: string;
  bytes: number;
}

export interface PushSnapshotOptions {
  /** Base URL of the yastr deployment, e.g. https://yastr.cloud or http://127.0.0.1:8787 */
  apiBaseUrl: string;
  /** Scoped API key minted in Settings -> Workspace & API Keys (`yst_...` with `sync:write` scope) */
  apiKey: string;
  /** Local directory containing `<table_name>.csv` or `<table_name>.parquet` extracts */
  localRawDir: string;
  /** Unique sync run ID (`^[a-zA-Z0-9_-]{1,64}$`) */
  runId: string;
  /** Snapshot business date (`YYYY-MM-DD`) passed to `/api/v1/sync/complete/:run_id` */
  asOfDate: string;
  /** Optional explicit format preference when both .csv and .parquet exist */
  preferredFormat?: 'csv' | 'parquet';
  /** Preview discovered files and URLs without making network requests */
  dryRun?: boolean;
  /** Upload tables only without calling `/complete/:run_id` */
  skipComplete?: boolean;
  /** Max retries per table upload on 5xx/network errors (default: 2) */
  maxRetries?: number;
  /** Injectable fetch implementation (for tests) */
  fetchImpl?: typeof fetch;
}

export interface UploadedTableResult {
  table: AllowedErpTable;
  format: 'csv' | 'parquet';
  file_name: string;
  bytes: number;
  status: number;
  attempts: number;
  r2_key?: string;
}

export interface PushSnapshotResult {
  ok: boolean;
  dry_run: boolean;
  api_base_url: string;
  run_id: string;
  as_of_date: string;
  tables_uploaded: UploadedTableResult[];
  completion: {
    called: boolean;
    status?: string;
    actions_generated?: number;
    outcomes_detected?: number;
    error_message?: string | null;
  };
}

/**
 * Scans `localRawDir` for recognised ERP extract files (`<table_name>.csv` or `.parquet`).
 * Returns them in deterministic `ALLOWED_ERP_TABLES` order.
 */
export function discoverRawTableFiles(
  localRawDir: string,
  preferredFormat?: 'csv' | 'parquet',
): DiscoveredTableFile[] {
  if (!existsSync(localRawDir)) {
    throw new Error(`Raw snapshot directory does not exist: ${localRawDir}`);
  }

  const entries = readdirSync(localRawDir);
  const byTable = new Map<AllowedErpTable, DiscoveredTableFile>();

  for (const name of entries) {
    const match = /^([a-z_]+)\.(csv|parquet)$/i.exec(name);
    if (!match) continue;
    const table = match[1]!.toLowerCase();
    const format = match[2]!.toLowerCase() as 'csv' | 'parquet';
    if (!ALLOWED_SET.has(table)) continue;

    const fullPath = join(localRawDir, name);
    const st = statSync(fullPath);
    if (!st.isFile() || st.size === 0) continue;

    const typedTable = table as AllowedErpTable;
    const existing = byTable.get(typedTable);
    if (!existing) {
      byTable.set(typedTable, {
        table: typedTable,
        format,
        fileName: name,
        filePath: fullPath,
        bytes: st.size,
      });
    } else if (preferredFormat && format === preferredFormat) {
      byTable.set(typedTable, {
        table: typedTable,
        format,
        fileName: name,
        filePath: fullPath,
        bytes: st.size,
      });
    } else if (!preferredFormat && format === 'parquet' && existing.format === 'csv') {
      byTable.set(typedTable, {
        table: typedTable,
        format,
        fileName: name,
        filePath: fullPath,
        bytes: st.size,
      });
    }
  }

  const ordered: DiscoveredTableFile[] = [];
  for (const table of ALLOWED_ERP_TABLES) {
    const item = byTable.get(table);
    if (item) ordered.push(item);
  }
  return ordered;
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/api/v1')) {
    return trimmed.slice(0, -'/api/v1'.length);
  }
  return trimmed;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  maxRetries: number,
): Promise<{ res: Response; attempts: number }> {
  let attempt = 0;
  let lastErr: unknown;

  while (attempt <= maxRetries) {
    attempt++;
    try {
      const res = await fetchFn(url, init);
      if (res.status < 500 || attempt > maxRetries) {
        return { res, attempts: attempt };
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
      if (attempt > maxRetries) throw err;
    }
    await sleepMs(Math.min(2000, 200 * 2 ** (attempt - 1)));
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Outbound-only HTTPS pusher for customer ERP machines (zero inbound firewall ports).
 * Uploads discovered CSV/Parquet files via `yst_...` Bearer API key to
 * `POST /api/v1/sync/upload/:run_id/:table?format=csv|parquet` and then triggers
 * `POST /api/v1/sync/complete/:run_id`.
 */
export async function pushRawSnapshot(options: PushSnapshotOptions): Promise<PushSnapshotResult> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(options.runId)) {
    throw new Error(`Invalid run_id "${options.runId}": must match ^[a-zA-Z0-9_-]{1,64}$`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.asOfDate)) {
    throw new Error(`Invalid as_of_date "${options.asOfDate}": expected YYYY-MM-DD`);
  }
  if (!options.dryRun && (!options.apiKey || !options.apiKey.startsWith('yst_'))) {
    throw new Error('Missing or invalid API key: expected a scoped yst_... Bearer key');
  }

  const baseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const files = discoverRawTableFiles(options.localRawDir, options.preferredFormat);
  if (files.length === 0) {
    throw new Error(
      `No recognised ERP table files (${ALLOWED_ERP_TABLES.join(', ')}) found in ${options.localRawDir}`,
    );
  }

  if (options.dryRun) {
    return {
      ok: true,
      dry_run: true,
      api_base_url: baseUrl,
      run_id: options.runId,
      as_of_date: options.asOfDate,
      tables_uploaded: files.map((f) => ({
        table: f.table,
        format: f.format,
        file_name: f.fileName,
        bytes: f.bytes,
        status: 0,
        attempts: 0,
      })),
      completion: { called: false },
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? 2;
  const uploaded: UploadedTableResult[] = [];

  for (const file of files) {
    const body = readFileSync(file.filePath);
    const url = `${baseUrl}/api/v1/sync/upload/${encodeURIComponent(options.runId)}/${encodeURIComponent(file.table)}?format=${file.format}`;
    const { res, attempts } = await fetchWithRetry(
      fetchFn,
      url,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type':
            file.format === 'parquet' ? 'application/octet-stream' : 'text/csv; charset=utf-8',
        },
        body,
      },
      maxRetries,
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Upload failed for ${file.fileName} (${file.table}): HTTP ${res.status}${errText ? ` — ${errText}` : ''}`,
      );
    }

    const payload = (await res.json().catch(() => ({}))) as {
      data?: { r2_key?: string };
    };

    uploaded.push({
      table: file.table,
      format: file.format,
      file_name: file.fileName,
      bytes: file.bytes,
      status: res.status,
      attempts,
      r2_key: payload.data?.r2_key,
    });
  }

  if (options.skipComplete) {
    return {
      ok: true,
      dry_run: false,
      api_base_url: baseUrl,
      run_id: options.runId,
      as_of_date: options.asOfDate,
      tables_uploaded: uploaded,
      completion: { called: false },
    };
  }

  const completeUrl = `${baseUrl}/api/v1/sync/complete/${encodeURIComponent(options.runId)}`;
  const { res: completeRes } = await fetchWithRetry(
    fetchFn,
    completeUrl,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ as_of_date: options.asOfDate }),
    },
    maxRetries,
  );

  if (!completeRes.ok) {
    const errText = await completeRes.text().catch(() => '');
    throw new Error(
      `Sync completion failed for run ${options.runId}: HTTP ${completeRes.status}${errText ? ` — ${errText}` : ''}`,
    );
  }

  const completeJson = (await completeRes.json().catch(() => ({}))) as {
    data?: {
      status?: string;
      actions_generated?: number;
      outcomes_detected?: number;
      error_message?: string | null;
    };
  };

  return {
    ok: completeJson.data?.status !== 'failed',
    dry_run: false,
    api_base_url: baseUrl,
    run_id: options.runId,
    as_of_date: options.asOfDate,
    tables_uploaded: uploaded,
    completion: {
      called: true,
      status: completeJson.data?.status,
      actions_generated: completeJson.data?.actions_generated,
      outcomes_detected: completeJson.data?.outcomes_detected,
      error_message: completeJson.data?.error_message ?? null,
    },
  };
}
