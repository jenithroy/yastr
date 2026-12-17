import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

describe('Public Waitlist API, Rate Limiting, Turnstile & Notifications', () => {
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];
  const app = createApp();

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);
    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-test',
      SESSION_COOKIE_SECURE: 'false',
    };
    rawSql = shim.raw;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects invalid email addresses with 400', async () => {
    const res = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
        body: JSON.stringify({ email: 'not-an-email' }),
      },
      env,
    );
    expect(res.status).toBe(400);
  });

  it('persists new work email signups, fires webhook once, and handles duplicates idempotently', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    const webhookEnv: Env = {
      ...env,
      WAITLIST_WEBHOOK_URL: 'https://hooks.slack.com/services/T000/B000/XXX',
    };

    const first = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Vitest-Landing-Test/1.0',
          'cf-connecting-ip': '203.0.113.11',
        },
        body: JSON.stringify({ email: '  Founder@Example.CO.UK  ', source: 'landing' }),
      },
      webhookEnv,
    );

    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      data: { registered: boolean; already_registered: boolean };
    };
    expect(firstBody.data.registered).toBe(true);
    expect(firstBody.data.already_registered).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://hooks.slack.com/services/T000/B000/XXX');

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

    // Submitting again returns 200 idempotently without duplicating the row or re-firing webhook
    const second = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
        body: JSON.stringify({ email: 'founder@example.co.uk' }),
      },
      webhookEnv,
    );

    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      data: { registered: boolean; already_registered: boolean };
    };
    expect(secondBody.data.registered).toBe(true);
    expect(secondBody.data.already_registered).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const countRow = rawSql.prepare('SELECT COUNT(*) as cnt FROM waitlist_signups').get() as {
      cnt: number;
    };
    expect(countRow.cnt).toBe(1);
  });

  it('enforces Turnstile verification when TURNSTILE_SECRET_KEY is configured', async () => {
    const tsEnv: Env = {
      ...env,
      TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    };

    // Missing token -> 400
    const missing = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
        body: JSON.stringify({ email: 'missing@example.co.uk' }),
      },
      tsEnv,
    );
    expect(missing.status).toBe(400);

    // Invalid token -> 403
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false }), { status: 200 }),
    );
    const rejected = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
        body: JSON.stringify({ email: 'bad@example.co.uk', turnstile_token: 'bad-tok' }),
      },
      tsEnv,
    );
    expect(rejected.status).toBe(403);

    // Valid token -> 201
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    const accepted = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
        body: JSON.stringify({ email: 'good@example.co.uk', turnstile_token: 'good-tok' }),
      },
      tsEnv,
    );
    expect(accepted.status).toBe(201);
  });

  it('rate-limits repeated waitlist requests from the same IP', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await app.request(
        '/api/v1/waitlist',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
          body: JSON.stringify({ email: `spam${i}@example.co.uk` }),
        },
        env,
      );
      expect(res.status).toBe(201);
    }

    const blocked = await app.request(
      '/api/v1/waitlist',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
        body: JSON.stringify({ email: 'spam6@example.co.uk' }),
      },
      env,
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('restricts GET /api/v1/waitlist strictly to admin role', async () => {
    const unauth = await app.request('/api/v1/waitlist', {}, env);
    expect(unauth.status).toBe(401);

    // Owner cannot read global waitlist signups
    const ownerLogin = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.60' },
        body: JSON.stringify({ email: 'owner@thames.test', password: 'yastr-dev-password' }),
      },
      env,
    );
    const ownerRes = await app.request(
      '/api/v1/waitlist',
      { headers: { cookie: extractCookie(ownerLogin) } },
      env,
    );
    expect(ownerRes.status).toBe(403);

    // Admin can list waitlist signups
    const adminLogin = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.61' },
        body: JSON.stringify({ email: 'admin@thames.test', password: 'yastr-dev-password' }),
      },
      env,
    );
    const adminRes = await app.request(
      '/api/v1/waitlist',
      { headers: { cookie: extractCookie(adminLogin) } },
      env,
    );
    expect(adminRes.status).toBe(200);
    const body = (await adminRes.json()) as {
      data: { total: number; items: Array<{ email: string }> };
    };
    expect(body.data.total).toBeGreaterThanOrEqual(1);
    expect(body.data.items.some((i) => i.email === 'founder@example.co.uk')).toBe(true);
  });
});
