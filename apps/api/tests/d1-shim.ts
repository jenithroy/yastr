import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export function loadDrizzleMigrationsSql(drizzleDir: string): string {
  return readdirSync(drizzleDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(resolve(drizzleDir, name), 'utf8'))
    .join('\n');
}

/**
 * Lightweight D1Database adapter backed by Node 24 built-in node:sqlite (DatabaseSync)
 * for fast, zero-dependency local Vitest integration tests against real SQLite + Drizzle.
 */
export function createSqliteD1Shim(sqlMigration?: string): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  if (sqlMigration) {
    raw.exec(sqlMigration);
  }

  class ShimPreparedStatement {
    private boundParams: SQLInputValue[] = [];

    constructor(private readonly query: string) {}

    bind(...values: unknown[]): this {
      this.boundParams = values.map((v) => {
        if (v === undefined) return null;
        if (typeof v === 'boolean') return v ? 1 : 0;
        return v as SQLInputValue;
      });
      return this;
    }

    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = raw.prepare(this.query);
      const row = stmt.get(...this.boundParams) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] ?? null) as T;
      return row as T;
    }

    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const stmt = raw.prepare(this.query);
      const results = stmt.all(...this.boundParams) as T[];
      return {
        results,
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: results.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    }

    async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
      const stmt = raw.prepare(this.query);
      stmt.setReturnArrays(true);
      const dataRows = stmt.all(...this.boundParams) as unknown as T[];
      if (options?.columnNames) {
        const cols = stmt.columns().map((c) => c.name);
        return [cols as unknown as T, ...dataRows];
      }
      return dataRows;
    }

    async runInBatch(): Promise<D1Result> {
      return /^\s*(select|with)\b/i.test(this.query) ? this.all() : this.run();
    }

    async run(): Promise<D1Result> {
      const stmt = raw.prepare(this.query);
      const info = stmt.run(...this.boundParams);
      return {
        results: [],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: Number(info.changes ?? 0),
          last_row_id: Number(info.lastInsertRowid ?? 0),
          changed_db: Number(info.changes ?? 0) > 0,
          changes: Number(info.changes ?? 0),
        },
      };
    }
  }

  const db = {
    prepare(query: string) {
      return new ShimPreparedStatement(query);
    },
    // Mirrors D1: a batch is one implicit transaction — all statements commit or none do.
    async batch(statements: ShimPreparedStatement[]) {
      const results: D1Result[] = [];
      raw.exec('BEGIN');
      try {
        for (const s of statements) {
          results.push(await s.runInBatch());
        }
        raw.exec('COMMIT');
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
      return results;
    },
    async exec(query: string) {
      raw.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return { db, raw };
}
