import type { Context } from 'hono';
import type { AppContextEnv } from '../env.js';

export interface RateLimitCheckOptions {
  binding?: RateLimit;
  namespace: string;
  identifier: string;
  max: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * Extracts the client IP from Cloudflare's edge header, falling back to X-Forwarded-For.
 */
export function getClientIp(c: Context<AppContextEnv>): string {
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return 'unknown';
}

/**
 * Enforces an optional Cloudflare Workers RateLimit edge binding followed by
 * an atomic D1 fixed-window counter so brute-force and spam are stopped globally
 * before expensive work (such as 100k-iteration PBKDF2) runs.
 */
export async function checkRateLimit(
  c: Context<AppContextEnv>,
  opts: RateLimitCheckOptions,
): Promise<RateLimitResult> {
  const key = `${opts.namespace}:${opts.identifier}`.slice(0, 180);

  if (opts.binding) {
    const edgeOutcome = await opts.binding.limit({ key });
    if (!edgeOutcome.success) {
      return {
        allowed: false,
        retryAfterSeconds: 60,
        remaining: 0,
      };
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const nextReset = nowSec + opts.windowSeconds;

  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at)
     VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at <= ?3 THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= ?3 THEN ?2 ELSE rate_limits.reset_at END
     RETURNING count, reset_at`,
  )
    .bind(key, nextReset, nowSec)
    .first<{ count: number; reset_at: number }>();

  const count = Number(row?.count ?? 1);
  const resetAt = Number(row?.reset_at ?? nextReset);
  const retryAfterSeconds = Math.max(1, resetAt - nowSec);

  if (count > opts.max) {
    return {
      allowed: false,
      retryAfterSeconds,
      remaining: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds,
    remaining: Math.max(0, opts.max - count),
  };
}
