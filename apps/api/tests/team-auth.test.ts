import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { pruneExpiredAuthRecords } from '../src/services/auth-hygiene.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

async function login(
  app: ReturnType<typeof createApp>,
  env: Env,
  email: string,
  password: string,
  ip: string,
): Promise<string> {
  const res = await app.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ email, password }),
    },
    env,
  );
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${await res.text()}`);
  }
  return extractCookie(res);
}

describe('Slice 4: Multi-Tenant Team Management, Invites & Auth Lifecycle', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let northOwnerCookie: string;

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);
    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-test',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
    };

    ownerCookie = await login(app, env, 'owner@thames.test', 'yastr-dev-password', '198.51.100.61');
    repCookie = await login(app, env, 'alice@thames.test', 'yastr-dev-password', '198.51.100.62');
    northOwnerCookie = await login(app, env, 'owner@north.test', 'yastr-dev-password', '198.51.100.63');
  });

  it('enforces RBAC on team & company settings and handles invite -> accept -> deactivate -> session revocation', async () => {
    // Sales rep cannot access team list or invite users
    const repTeam = await app.request('/api/v1/team/users', { headers: { cookie: repCookie } }, env);
    expect(repTeam.status).toBe(403);

    // Inviting a sales_rep without rep_code fails validation
    const missingRepCode = await app.request(
      '/api/v1/team/invites',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ email: 'charlie@thames.test', role: 'sales_rep' }),
      },
      env,
    );
    expect(missingRepCode.status).toBe(400);

    // Owner creates valid invite
    const inviteRes = await app.request(
      '/api/v1/team/invites',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ email: 'charlie@thames.test', role: 'sales_rep', rep_code: 'REP_C' }),
      },
      env,
    );
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as {
      data: { id: string; invite_token: string; email: string };
    };
    expect(inviteBody.data.invite_token.length).toBeGreaterThan(20);

    // Invited user accepts invite and receives a live session cookie
    const acceptRes = await app.request(
      '/api/v1/auth/accept-invite',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.64' },
        body: JSON.stringify({
          token: inviteBody.data.invite_token,
          name: 'Charlie Evans',
          password: 'strong-new-password-123',
        }),
      },
      env,
    );
    expect(acceptRes.status).toBe(201);
    const charlieCookie = extractCookie(acceptRes);
    const acceptBody = (await acceptRes.json()) as { data: { principal: { user_id: string; rep_code: string } } };
    const charlieId = acceptBody.data.principal.user_id;
    expect(acceptBody.data.principal.rep_code).toBe('REP_C');

    // Reusing the same invite token fails
    const replayRes = await app.request(
      '/api/v1/auth/accept-invite',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.64' },
        body: JSON.stringify({
          token: inviteBody.data.invite_token,
          name: 'Replay User',
          password: 'strong-new-password-123',
        }),
      },
      env,
    );
    expect(replayRes.status).toBe(400);

    // Charlie's session works on /me
    const charlieMe = await app.request('/api/v1/me', { headers: { cookie: charlieCookie } }, env);
    expect(charlieMe.status).toBe(200);

    // Cross-tenant isolation: North owner cannot modify Thames user
    const crossTenant = await app.request(
      `/api/v1/team/users/${charlieId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: northOwnerCookie },
        body: JSON.stringify({ active: false }),
      },
      env,
    );
    expect(crossTenant.status).toBe(404);

    // Owner deactivates Charlie -> sessions immediately revoked
    const deactivateRes = await app.request(
      `/api/v1/team/users/${charlieId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ active: false }),
      },
      env,
    );
    expect(deactivateRes.status).toBe(200);
    const deactivateBody = (await deactivateRes.json()) as { data: { active: boolean; sessions_revoked: number } };
    expect(deactivateBody.data.active).toBe(false);
    expect(deactivateBody.data.sessions_revoked).toBeGreaterThanOrEqual(1);

    // Charlie's existing session is immediately rejected
    const revokedMe = await app.request('/api/v1/me', { headers: { cookie: charlieCookie } }, env);
    expect(revokedMe.status).toBe(401);

    // Owner cannot deactivate themselves
    const teamList = (await (
      await app.request('/api/v1/team/users', { headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { users: Array<{ id: string; email: string }> } };
    const ownerRow = teamList.data.users.find((u) => u.email === 'owner@thames.test');
    const selfDeactivate = await app.request(
      `/api/v1/team/users/${ownerRow!.id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ active: false }),
      },
      env,
    );
    expect(selfDeactivate.status).toBe(400);

    // Company settings update
    const settingsRes = await app.request(
      '/api/v1/company/settings',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'Thames Valley Wholesale Ltd', daily_email_limit: 75 }),
      },
      env,
    );
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      data: { name: string; daily_email_limit: number };
    };
    expect(settingsBody.data.name).toBe('Thames Valley Wholesale Ltd');
    expect(settingsBody.data.daily_email_limit).toBe(75);
  });

  it('supports password change, password reset lifecycle, gated registration, and Cron pruning', async () => {
    // Open two sessions for bob@thames.test
    const bobSession1 = await login(app, env, 'bob@thames.test', 'yastr-dev-password', '198.51.100.65');
    const bobSession2 = await login(app, env, 'bob@thames.test', 'yastr-dev-password', '198.51.100.66');

    // Change password from session 1 -> session 2 is revoked, session 1 stays valid
    const changeRes = await app.request(
      '/api/v1/auth/password/change',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: bobSession1 },
        body: JSON.stringify({
          current_password: 'yastr-dev-password',
          new_password: 'bob-rotated-password-2026',
        }),
      },
      env,
    );
    expect(changeRes.status).toBe(200);

    expect((await app.request('/api/v1/me', { headers: { cookie: bobSession1 } }, env)).status).toBe(200);
    expect((await app.request('/api/v1/me', { headers: { cookie: bobSession2 } }, env)).status).toBe(401);

    // Request password reset (dry_run returns token) and confirm reset
    const reqReset = await app.request(
      '/api/v1/auth/password/reset-request',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.67' },
        body: JSON.stringify({ email: 'bob@thames.test' }),
      },
      env,
    );
    expect(reqReset.status).toBe(200);
    const reqResetBody = (await reqReset.json()) as { data: { dry_run_reset_token?: string } };
    expect(reqResetBody.data.dry_run_reset_token).toBeDefined();

    const confirmReset = await app.request(
      '/api/v1/auth/password/reset-confirm',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.67' },
        body: JSON.stringify({
          token: reqResetBody.data.dry_run_reset_token,
          new_password: 'bob-final-password-2026',
        }),
      },
      env,
    );
    expect(confirmReset.status).toBe(200);

    // Session 1 was revoked by password reset; new password logs in cleanly
    expect((await app.request('/api/v1/me', { headers: { cookie: bobSession1 } }, env)).status).toBe(401);
    const bobNewSession = await login(app, env, 'bob@thames.test', 'bob-final-password-2026', '198.51.100.68');
    expect(bobNewSession).toContain('yastr_session=');

    // Public registration is blocked by default
    const blockedReg = await app.request(
      '/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.69' },
        body: JSON.stringify({
          company_name: 'Cotswold Foods',
          name: 'Hannah Reid',
          email: 'hannah@cotswold.test',
          password: 'cotswold-password-123',
        }),
      },
      env,
    );
    expect(blockedReg.status).toBe(403);

    // When ALLOW_PUBLIC_SIGNUP=true, registration provisions an isolated company + owner
    const openEnv: Env = { ...env, ALLOW_PUBLIC_SIGNUP: 'true' };
    const regRes = await app.request(
      '/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.70' },
        body: JSON.stringify({
          company_name: 'Cotswold Foods',
          name: 'Hannah Reid',
          email: 'hannah@cotswold.test',
          password: 'cotswold-password-123',
        }),
      },
      openEnv,
    );
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as { data: { principal: { role: string }; company: { name: string } } };
    expect(regBody.data.principal.role).toBe('owner');
    expect(regBody.data.company.name).toBe('Cotswold Foods');

    // Cron pruning deletes used reset tokens and expired sessions/rate limits
    const future = new Date(Date.now() + 48 * 3_600_000);
    const pruneSummary = await pruneExpiredAuthRecords(env.DB, future);
    expect(pruneSummary.reset_tokens_deleted).toBeGreaterThanOrEqual(1);
    expect(pruneSummary.sessions_deleted).toBeGreaterThanOrEqual(1);
    expect(pruneSummary.rate_limits_deleted).toBeGreaterThanOrEqual(1);
  });
});
