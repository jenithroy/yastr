import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function assertSafeIdentifier(label: string, value: string): string {
  if (!SAFE_ID_RE.test(value)) {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
  return value;
}

export interface StorageConfig {
  mode: 'local' | 'r2';
  localRoot?: string;
  r2Bucket?: string;
  r2AccountId?: string;
  r2AccessKeyId?: string;
  r2SecretAccessKey?: string;
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  if (env.R2_BUCKET && env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    return {
      mode: 'r2',
      r2Bucket: env.R2_BUCKET,
      r2AccountId: env.R2_ACCOUNT_ID,
      r2AccessKeyId: env.R2_ACCESS_KEY_ID,
      r2SecretAccessKey: env.R2_SECRET_ACCESS_KEY,
    };
  }
  return {
    mode: 'local',
    localRoot: resolve(env.STORAGE_ROOT ?? resolve(process.cwd(), '../../.local-r2')),
  };
}

export function getZonePath(
  storage: StorageConfig,
  companyId: string,
  zone: 'raw' | 'staging' | 'ont',
  runId: string,
): string {
  assertSafeIdentifier('companyId', companyId);
  assertSafeIdentifier('runId', runId);

  if (storage.mode === 'r2') {
    return `r2://${storage.r2Bucket}/${companyId}/${zone}/${runId}`;
  }
  const full = resolve(storage.localRoot!, companyId, zone, runId);
  if (zone !== 'raw') {
    mkdirSync(full, { recursive: true });
  }
  return full.replace(/\\/g, '/');
}

export async function openDuckDB(storage: StorageConfig): Promise<{
  instance: DuckDBInstance;
  conn: DuckDBConnection;
  close: () => void;
}> {
  const options: Record<string, string> = {};
  if (process.env.DUCKDB_EXTENSION_DIR) {
    options.extension_directory = process.env.DUCKDB_EXTENSION_DIR;
  }

  const instance = await DuckDBInstance.create(':memory:', options);
  const conn = await instance.connect();

  if (storage.mode === 'r2') {
    await conn.run('LOAD httpfs; LOAD parquet;');
    const esc = (v: string) => v.replace(/'/g, "''");
    await conn.run(`
      CREATE SECRET r2_secret (
        TYPE R2,
        KEY_ID '${esc(storage.r2AccessKeyId!)}',
        SECRET '${esc(storage.r2SecretAccessKey!)}',
        ACCOUNT_ID '${esc(storage.r2AccountId!)}'
      );
    `);
  }

  return {
    instance,
    conn,
    close: () => {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

/**
 * Helper to read all rows from a DuckDB query as plain JS objects with normalized JS primitives
 * (converting DuckDB BigInt / Decimal / Date values into plain numbers/strings).
 */
export async function queryAll<T = Record<string, unknown>>(
  conn: DuckDBConnection,
  sql: string,
): Promise<T[]> {
  const reader = await conn.runAndReadAll(sql);
  const rows = reader.getRowObjectsJS();
  return rows.map((row) => normalizeDuckDbRow(row) as T);
}

function normalizeDuckDbValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') return Number(val);
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    // DuckDBDateValue { days: number }
    if (typeof obj.days === 'number' && Object.keys(obj).length === 1) {
      const dt = new Date(obj.days * 86_400_000);
      return dt.toISOString().slice(0, 10);
    }
    // DuckDBTimestampValue { micros: bigint }
    if (typeof obj.micros === 'bigint' && Object.keys(obj).length === 1) {
      return new Date(Number(obj.micros / 1000n)).toISOString();
    }
    // DuckDBDecimalValue { width, scale, value }
    if (typeof obj.scale === 'number' && typeof obj.value === 'bigint') {
      return Number(obj.value) / 10 ** obj.scale;
    }
    if (Array.isArray(val)) {
      return val.map(normalizeDuckDbValue);
    }
    return normalizeDuckDbRow(obj);
  }
  return val;
}

function normalizeDuckDbRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeDuckDbValue(v);
  }
  return out;
}
