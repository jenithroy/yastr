import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const ENGINE_PORT = 8080;
const API_PORT = 8787;
const XDG_DIR = resolve(ROOT, '.wrangler-xdg');
mkdirSync(XDG_DIR, { recursive: true });

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function killTree(proc) {
  if (!proc || proc.killed) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/f', '/t'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

const engineProc = spawn(process.execPath, ['apps/engine/dist/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(ENGINE_PORT),
    STORAGE_ROOT: resolve(ROOT, '.local-r2'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const wranglerJs = resolve(ROOT, 'node_modules/wrangler/bin/wrangler.js');

const apiProc = spawn(process.execPath, [wranglerJs, 'dev', '--port', String(API_PORT), '--ip', '127.0.0.1'], {
  cwd: resolve(ROOT, 'apps/api'),
  env: {
    ...process.env,
    WRANGLER_HIDE_BANNER: 'true',
    XDG_CONFIG_HOME: XDG_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let engineLogs = '';
let apiLogs = '';
engineProc.stdout.on('data', (d) => (engineLogs += d.toString()));
engineProc.stderr.on('data', (d) => (engineLogs += d.toString()));
apiProc.stdout.on('data', (d) => (apiLogs += d.toString()));
apiProc.stderr.on('data', (d) => (apiLogs += d.toString()));

try {
  await waitForHttp(`http://127.0.0.1:${ENGINE_PORT}/health`, 20000);
  await waitForHttp(`http://127.0.0.1:${API_PORT}/api/v1/health`, 30000);

  // 1. Verify Workers Static Assets serves the compiled React SPA at /
  const htmlRes = await fetch(`http://127.0.0.1:${API_PORT}/`);
  if (!htmlRes.ok) throw new Error(`Expected 200 on /, got ${htmlRes.status}`);
  const html = await htmlRes.text();
  if (!html.includes('yastr')) throw new Error('Expected yastr title in served index.html');

  // 2. Sign in as owner@thames.test
  const loginRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@thames.test', password: 'yastr-dev-password' }),
  });
  if (!loginRes.ok) throw new Error(`Login failed: ${loginRes.status} ${await loginRes.text()}`);
  const setCookie = loginRes.headers.get('set-cookie');
  if (!setCookie) throw new Error('Missing Set-Cookie on login');
  const cookie = setCookie.split(';')[0];

  // 3. Trigger live day_1 pipeline through Worker -> Engine HTTP -> DuckDB Parquet -> D1
  const runRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/runs/trigger`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ run_id: 'run_thames_day1', as_of_date: '2026-12-16' }),
  });
  if (!runRes.ok) throw new Error(`Trigger run failed: ${runRes.status} ${await runRes.text()}`);
  const runBody = await runRes.json();
  if (runBody.data.status !== 'succeeded' || runBody.data.actions_generated !== 7) {
    throw new Error(`Unexpected pipeline result: ${JSON.stringify(runBody)}`);
  }

  // 4. Query governed Customer list & Actions Inbox
  const custRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/objects/customer`, {
    headers: { cookie },
  });
  const custBody = await custRes.json();
  if (custBody.data.items.length !== 12) {
    throw new Error(`Expected 12 golden customers, got ${custBody.data.items.length}`);
  }

  const actRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/actions`, {
    headers: { cookie },
  });
  const actBody = await actRes.json();
  if (actBody.data.items.length !== 7) {
    throw new Error(`Expected 7 actions in inbox, got ${actBody.data.items.length}`);
  }

  // 5. Check authenticated /health endpoint
  const healthRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health`, {
    headers: { cookie },
  });
  const healthBody = await healthRes.json();
  if (healthBody.data.failed_checks !== 0 || healthBody.data.last_pipeline_run?.run_id !== 'run_thames_day1') {
    throw new Error(`Unexpected health response: ${JSON.stringify(healthBody)}`);
  }

  console.log(
    JSON.stringify(
      {
        smoke_status: 'PASSED',
        static_spa_served: true,
        pipeline_run: runBody.data.run_id,
        golden_customers: custBody.data.items.length,
        inbox_actions: actBody.data.items.length,
        open_impact_gbp: actBody.data.summary.open_impact.amount,
        health_status: healthBody.data.status,
      },
      null,
      2,
    ),
  );
} catch (err) {
  console.error('SMOKE CHECK FAILED:', err);
  console.error('--- ENGINE LOGS ---\n', engineLogs);
  console.error('--- WRANGLER LOGS ---\n', apiLogs);
  process.exitCode = 1;
} finally {
  killTree(apiProc);
  killTree(engineProc);
  setTimeout(() => process.exit(process.exitCode ?? 0), 300);
}
