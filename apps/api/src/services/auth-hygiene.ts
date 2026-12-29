export interface AuthPruneSummary {
  sessions_deleted: number;
  reset_tokens_deleted: number;
  rate_limits_deleted: number;
  read_audit_events_deleted: number;
}

const READ_AUDIT_RETENTION_DAYS = 90;

/**
 * Cron hygiene routine: removes expired sessions, expired/used password reset tokens,
 * expired fixed-window rate limit rows, and high-volume read-only audit events older
 * than 90 days (while preserving all mutation, decision, email, merge & DQ audit events forever).
 */
export async function pruneExpiredAuthRecords(
  d1: D1Database,
  now: Date = new Date(),
): Promise<AuthPruneSummary> {
  const nowIso = now.toISOString();
  const nowSec = Math.floor(now.getTime() / 1000);
  const readAuditCutoffIso = new Date(
    now.getTime() - READ_AUDIT_RETENTION_DAYS * 86_400_000,
  ).toISOString();

  const [sessRes, resetRes, rateRes, auditRes] = await Promise.all([
    d1.prepare('DELETE FROM sessions WHERE expires_at <= ?1').bind(nowIso).run(),
    d1
      .prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ?1 OR used_at IS NOT NULL')
      .bind(nowIso)
      .run(),
    d1.prepare('DELETE FROM rate_limits WHERE reset_at <= ?1').bind(nowSec).run(),
    d1
      .prepare(
        `DELETE FROM audit_events
         WHERE event_type IN ('view_actions', 'ontology_query', 'mcp_tool_call')
           AND created_at < ?1`,
      )
      .bind(readAuditCutoffIso)
      .run(),
  ]);

  return {
    sessions_deleted: Number(sessRes.meta?.changes ?? 0),
    reset_tokens_deleted: Number(resetRes.meta?.changes ?? 0),
    rate_limits_deleted: Number(rateRes.meta?.changes ?? 0),
    read_audit_events_deleted: Number(auditRes.meta?.changes ?? 0),
  };
}
