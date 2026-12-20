import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { buildCustomerMatchKey } from '@yastr/ontology';
import { crmCustomers, identityCrosswalk, ontObjectSnapshots } from '../db/schema.js';

/**
 * Keys written by the pre-B2.1 DuckDB staging SQL looked like `oakwoodbuildersltd|OX12AB`:
 * lowercase alphanumerics, a pipe, then an uppercase/digit postcode (possibly empty). Keys from
 * the shared rule always use a lowercase postcode and never end in a bare pipe.
 */
export function isLegacyEngineMatchKey(matchKey: string): boolean {
  return /^[a-z0-9]*\|[A-Z0-9]*$/.test(matchKey) && (matchKey.endsWith('|') || /[A-Z]/.test(matchKey));
}

export interface RekeySummary {
  dry_run: boolean;
  scanned: number;
  legacy_rows: number;
  rekeyed: number;
  unchanged: number;
  unresolved: Array<{ source_system: string; source_id: string; golden_id: string }>;
  samples: Array<{ golden_id: string; from: string; to: string }>;
}

/**
 * One-off backfill: recomputes legacy engine match keys with the shared @yastr/ontology rule so
 * new source systems can match those golden records. golden_id is never changed — only match_key.
 * Names/postcodes come from crm_customers, falling back to the latest engine customer snapshot.
 */
export async function rekeyLegacyCrosswalk(
  d1: D1Database,
  companyId: string,
  options: { dryRun?: boolean } = {},
): Promise<RekeySummary> {
  const dryRun = Boolean(options.dryRun);
  const db = drizzle(d1);

  const rows = await db
    .select()
    .from(identityCrosswalk)
    .where(and(eq(identityCrosswalk.companyId, companyId), eq(identityCrosswalk.entityType, 'customer')));
  const legacy = rows.filter((r) => isLegacyEngineMatchKey(r.matchKey));

  const summary: RekeySummary = {
    dry_run: dryRun,
    scanned: rows.length,
    legacy_rows: legacy.length,
    rekeyed: 0,
    unchanged: 0,
    unresolved: [],
    samples: [],
  };
  if (legacy.length === 0) return summary;

  const goldenIds = [...new Set(legacy.map((r) => r.goldenId))];
  const identity = new Map<string, { name: string; postcode: string }>();

  for (let i = 0; i < goldenIds.length; i += 50) {
    const chunk = goldenIds.slice(i, i + 50);
    const custRows = await db
      .select({ id: crmCustomers.id, name: crmCustomers.name, postcode: crmCustomers.postcode })
      .from(crmCustomers)
      .where(and(eq(crmCustomers.companyId, companyId), inArray(crmCustomers.id, chunk)));
    for (const c of custRows) identity.set(c.id, { name: c.name, postcode: c.postcode });

    const missing = chunk.filter((id) => !identity.has(id));
    if (missing.length > 0) {
      const snaps = await db
        .select({ objectId: ontObjectSnapshots.objectId, summaryJson: ontObjectSnapshots.summaryJson })
        .from(ontObjectSnapshots)
        .where(
          and(
            eq(ontObjectSnapshots.companyId, companyId),
            eq(ontObjectSnapshots.objectType, 'customer'),
            inArray(ontObjectSnapshots.objectId, missing),
          ),
        )
        .orderBy(desc(ontObjectSnapshots.runId));
      for (const snap of snaps) {
        if (identity.has(snap.objectId)) continue; // keep the first (latest run) hit
        try {
          const parsed = JSON.parse(snap.summaryJson) as { name?: string; postcode?: string };
          if (parsed.name) identity.set(snap.objectId, { name: parsed.name, postcode: parsed.postcode ?? '' });
        } catch {
          // ignore malformed snapshot
        }
      }
    }
  }

  for (const row of legacy) {
    const who = identity.get(row.goldenId);
    if (!who) {
      if (summary.unresolved.length < 20) {
        summary.unresolved.push({ source_system: row.sourceSystem, source_id: row.sourceId, golden_id: row.goldenId });
      }
      continue;
    }
    const nextKey = buildCustomerMatchKey(who.name, who.postcode);
    if (nextKey === row.matchKey) {
      summary.unchanged++;
      continue;
    }
    if (summary.samples.length < 10) summary.samples.push({ golden_id: row.goldenId, from: row.matchKey, to: nextKey });
    if (!dryRun) {
      await d1
        .prepare(
          `UPDATE identity_crosswalk SET match_key = ?1
           WHERE company_id = ?2 AND source_system = ?3 AND entity_type = 'customer' AND source_id = ?4`,
        )
        .bind(nextKey, companyId, row.sourceSystem, row.sourceId)
        .run();
    }
    summary.rekeyed++;
  }

  return summary;
}
