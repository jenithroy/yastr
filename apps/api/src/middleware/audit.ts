import { drizzle } from 'drizzle-orm/d1';
import { auditEvents } from '../db/schema.js';
import { randomId } from '../lib/crypto.js';

export interface AuditInput {
  companyId: string;
  userId?: string | null;
  role?: string | null;
  eventType: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only audit writer. Never updates or deletes existing rows.
 */
export async function writeAuditEvent(db: D1Database, input: AuditInput): Promise<void> {
  const orm = drizzle(db);
  await orm.insert(auditEvents).values({
    id: randomId('aud'),
    companyId: input.companyId,
    userId: input.userId ?? null,
    role: input.role ?? null,
    eventType: input.eventType,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
    createdAt: new Date().toISOString(),
  });
}
