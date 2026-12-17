import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Env } from '../src/env.js';
import { createSqliteD1Shim } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(resolve(__dirname, '../drizzle/0003_waitlist.sql'), 'utf8');

describe('Public Waitlist API', () => {
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];
  const app = createApp();

  beforeAll(() => {
    const shim = createSqliteD1Shim(migrationSql);
    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-test',
      SESSION_COOKIE_SECURE: 'false',
    };
    rawSql = shim.raw;
  });

  it('rejects invalid email addresses with 400', async () => {
    const res = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      },
      env,
    );
    expect(res.status).toBe(400);
  });

  it('persists new work email signups and handles duplicate submissions idempotently', async () => {
    const first = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Vitest-Landing-Test/1.0',
        },
        body: JSON.stringify({ email: '  Founder@Example.CO.UK  ', source: 'landing' }),
      },
      env,
    );

    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      data: { registered: boolean; already_registered: boolean };
    };
    expect(firstBody.data.registered).toBe(true);
    expect(firstBody.data.already_registered).toBe(false);

    const row = rawSql
      .prepare('SELECT email, source, user_agent FROM waitlist_signups WHERE email = ?')
      .get('founder@example.co.uk') as
      | { email: string; source: string; user_agent: string }
      | undefined;
    expect(row).toEqual({
      email: 'founder@example.co.uk',
      source: 'landing',
      user_agent: 'Vitest-Landing-Test/1.0',
    });

    // Submitting again returns 200 idempotently without duplicating the row
    const second = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'founder@example.co.uk' }),
      },
      env,
    );

    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      data: { registered: boolean; already_registered: boolean };
    };
    expect(secondBody.data.registered).toBe(true);
    expect(secondBody.data.already_registered).toBe(true);

    const countRow = rawSql.prepare('SELECT COUNT(*) as cnt FROM waitlist_signups').get() as {
      cnt: number;
    };
    expect(countRow.cnt).toBe(1);
  });
});
