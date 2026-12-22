import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverRawTableFiles, pushRawSnapshot } from '../src/upload.js';

describe('@yastr/sync-agent push CLI uploader', () => {
  const tempDirs: string[] = [];

  function makeTempRawDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'yastr-sync-test-'));
    tempDirs.push(dir);
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), content, 'utf8');
    }
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers recognised ERP CSV/Parquet files in deterministic order and ignores unknown files', () => {
    const dir = makeTempRawDir({
      'invoices.csv': 'id,amount\ninv1,100\n',
      'accounts.csv': 'id,name\nacc1,Acme\n',
      'accounts.parquet': 'PAR1mock',
      'random_notes.txt': 'ignored',
      'unknown_table.csv': 'ignored',
      'payments.csv': '', // empty file should be skipped
    });

    const discovered = discoverRawTableFiles(dir);
    expect(discovered.map((d) => `${d.table}.${d.format}`)).toEqual([
      'accounts.parquet',
      'invoices.csv',
    ]);

    const preferCsv = discoverRawTableFiles(dir, 'csv');
    expect(preferCsv.map((d) => `${d.table}.${d.format}`)).toEqual([
      'accounts.csv',
      'invoices.csv',
    ]);
  });

  it('supports dry-run mode without requiring network calls', async () => {
    const dir = makeTempRawDir({
      'accounts.csv': 'id,name\nacc1,Acme\n',
      'invoices.csv': 'id,amount\ninv1,250\n',
    });

    const result = await pushRawSnapshot({
      apiBaseUrl: 'https://yastr.cloud/',
      apiKey: '',
      localRawDir: dir,
      runId: 'run_dry_1',
      asOfDate: '2026-12-22',
      dryRun: true,
    });

    expect(result.ok).toBe(true);
    expect(result.dry_run).toBe(true);
    expect(result.api_base_url).toBe('https://yastr.cloud');
    expect(result.tables_uploaded).toHaveLength(2);
    expect(result.completion.called).toBe(false);
  });

  it('uploads tables with Bearer yst_ key, retries transient 503s, and triggers /sync/complete/:run_id', async () => {
    const dir = makeTempRawDir({
      'accounts.csv': 'id,name\nacc1,Acme\n',
      'invoices.csv': 'id,amount\ninv1,500\n',
    });

    const calls: Array<{ url: string; auth: string | null; method: string }> = [];
    let invoiceFailures = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        auth: headers.get('authorization'),
        method: init?.method ?? 'GET',
      });

      if (url.includes('/sync/upload/run_push_1/invoices') && invoiceFailures === 0) {
        invoiceFailures++;
        return new Response(JSON.stringify({ error: 'temporary upstream blip' }), { status: 503 });
      }

      if (url.includes('/sync/upload/')) {
        return new Response(
          JSON.stringify({
            data: { uploaded: true, r2_key: 'comp_thames/raw/run_push_1/mock.csv' },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/sync/complete/run_push_1')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { as_of_date: string };
        expect(body.as_of_date).toBe('2026-12-22');
        return new Response(
          JSON.stringify({
            data: {
              run_id: 'run_push_1',
              status: 'succeeded',
              actions_generated: 4,
              outcomes_detected: 1,
              error_message: null,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('not found', { status: 404 });
    };

    const result = await pushRawSnapshot({
      apiBaseUrl: 'https://yastr.cloud/api/v1/',
      apiKey: 'yst_test_key_1234567890abcdef',
      localRawDir: dir,
      runId: 'run_push_1',
      asOfDate: '2026-12-22',
      maxRetries: 2,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.tables_uploaded).toHaveLength(2);
    expect(result.tables_uploaded[1]?.attempts).toBe(2); // invoices retried once after 503
    expect(result.completion).toEqual({
      called: true,
      status: 'succeeded',
      actions_generated: 4,
      outcomes_detected: 1,
      error_message: null,
    });
    expect(calls.every((c) => c.auth === 'Bearer yst_test_key_1234567890abcdef')).toBe(true);
    expect(calls[0]?.url).toBe('https://yastr.cloud/api/v1/sync/upload/run_push_1/accounts?format=csv');
    expect(calls.at(-1)?.url).toBe('https://yastr.cloud/api/v1/sync/complete/run_push_1');
  });

  it('rejects missing or malformed API keys before making requests', async () => {
    const dir = makeTempRawDir({ 'accounts.csv': 'id,name\nacc1,Acme\n' });

    await expect(
      pushRawSnapshot({
        apiBaseUrl: 'https://yastr.cloud',
        apiKey: 'bad_key',
        localRawDir: dir,
        runId: 'run_bad_key',
        asOfDate: '2026-12-22',
      }),
    ).rejects.toThrow(/Missing or invalid API key/);
  });
});
