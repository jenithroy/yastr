import { buildCustomerMatchKey, mintGoldenCustomerId } from '@yastr/ontology';
import type { CrosswalkEntry, CrosswalkRedirect } from './types.js';

export interface StagedAccountForResolution {
  source_system: string;
  source_id: string;
  match_key: string;
}

export interface StagedAccountRow {
  source_system: string;
  source_id: string;
  customer_name: string | null;
  postcode: string | null;
}

/** Applies the shared @yastr/ontology match-key rule so engine and API keys are identical. */
export function toResolutionInputs(rows: StagedAccountRow[]): StagedAccountForResolution[] {
  return rows.map((r) => ({
    source_system: r.source_system,
    source_id: r.source_id,
    match_key: buildCustomerMatchKey(r.customer_name ?? '', r.postcode ?? ''),
  }));
}

export interface ResolutionResult {
  /** Complete mapping for every staged account in the current run */
  resolvedRows: Array<{
    source_system: string;
    source_id: string;
    golden_id: string;
    match_key: string;
  }>;
  /** Only newly minted entries that must be persisted to D1 identity_crosswalk */
  newEntries: CrosswalkEntry[];
}

function followRedirects(goldenId: string, redirectMap: Map<string, string>): string {
  let current = goldenId;
  const visited = new Set<string>();
  while (redirectMap.has(current) && !visited.has(current)) {
    visited.add(current);
    current = redirectMap.get(current)!;
  }
  return current;
}

/**
 * Deterministic identity crosswalk resolution.
 * Guarantees:
 * 1. Once minted for a (company_id, source_system, entity_type, source_id), golden_id NEVER changes.
 * 2. Multiple source systems matching the same deterministic match_key collapse into the same golden_id.
 * 3. Explicit merge events in identity_redirects redirect old golden_ids transparently.
 */
export async function resolveCustomerCrosswalk(
  companyId: string,
  runId: string,
  stagedAccounts: StagedAccountForResolution[],
  existingCrosswalk: CrosswalkEntry[],
  redirects: CrosswalkRedirect[],
  nowIso = new Date().toISOString(),
): Promise<ResolutionResult> {
  const redirectMap = new Map<string, string>();
  for (const r of redirects) {
    redirectMap.set(r.from_golden_id, r.to_golden_id);
  }

  const bySource = new Map<string, string>();
  const byMatchKey = new Map<string, string>();

  for (const entry of existingCrosswalk) {
    if (entry.company_id !== companyId || entry.entity_type !== 'customer') continue;
    const canonicalGolden = followRedirects(entry.golden_id, redirectMap);
    bySource.set(`${entry.source_system}|${entry.source_id}`, canonicalGolden);
    if (!byMatchKey.has(entry.match_key)) {
      byMatchKey.set(entry.match_key, canonicalGolden);
    }
  }

  // Deterministic ordering so match-key minting is independent of input file order
  const sorted = [...stagedAccounts].sort((a, b) => {
    if (a.match_key !== b.match_key) return a.match_key.localeCompare(b.match_key);
    if (a.source_system !== b.source_system) return a.source_system.localeCompare(b.source_system);
    return a.source_id.localeCompare(b.source_id);
  });

  const resolvedRows: ResolutionResult['resolvedRows'] = [];
  const newEntries: CrosswalkEntry[] = [];

  for (const row of sorted) {
    const srcKey = `${row.source_system}|${row.source_id}`;
    let goldenId = bySource.get(srcKey);

    if (!goldenId) {
      // Deterministic match against existing golden record with same normalized match_key
      const matched = byMatchKey.get(row.match_key);
      goldenId =
        matched ??
        followRedirects(
          await mintGoldenCustomerId(companyId, row.match_key, {
            sourceSystem: row.source_system,
            sourceId: row.source_id,
          }),
          redirectMap,
        );

      bySource.set(srcKey, goldenId);
      if (!byMatchKey.has(row.match_key)) {
        byMatchKey.set(row.match_key, goldenId);
      }

      newEntries.push({
        company_id: companyId,
        source_system: row.source_system,
        entity_type: 'customer',
        source_id: row.source_id,
        golden_id: goldenId,
        match_key: row.match_key,
        first_seen_run_id: runId,
        created_at: nowIso,
      });
    }

    resolvedRows.push({
      source_system: row.source_system,
      source_id: row.source_id,
      golden_id: goldenId,
      match_key: row.match_key,
    });
  }

  return { resolvedRows, newEntries };
}
