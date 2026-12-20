export interface AuthPruneSummary {
  sessions_deleted: number;
  reset_tokens_deleted: number;
  rate_limits_deleted: number;
}

/**
 * Cron hygiene routine: removes expired sessions, expired/used password reset tokens,
 * and expired fixed-window rate limit rows from D1.
 */
export async function pruneExpiredAuthRecords(
  d1: D1Database,
  now: Date = new Date(),
): Promise<AuthPruneSummary> {
  const nowIso = now.toISOString();
  const nowSec = Math.floor(now.getTime() / 1000);

  const [sessRes, resetRes, rateRes] = await Promise.all([
    d1.prepare('DELETE FROM sessions WHERE expires_at <= ?1').bind(nowIso).run(),
    d1
      .prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ?1 OR used_at IS NOT NULL')
      .bind(nowIso)
      .run(),
    d1.prepare('DELETE FROM rate_limits WHERE reset_at <= ?1').bind(nowSec).run(),
  ]);

  return {
    sessions_deleted: Number(sessRes.meta?.changes ?? 0),
    reset_tokens_deleted: Number(resetRes.meta?.changes ?? 0),
    rate_limits_deleted: Number(rateRes.meta?.changes ?? 0),
  };
}
