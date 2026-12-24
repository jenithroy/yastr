/**
 * Actions reach the UI with two evidence shapes: engine-synced rows carry `fields` plus source
 * metadata, while natively compiled playbooks send a bare `{ label, value }` pair.
 */
export interface RawEvidenceRow {
  label: string;
  value?: unknown;
  fields?: Record<string, unknown> | null;
  source_system?: string | null;
  source_id?: string | null;
  synced_at?: string | null;
}

export interface EvidenceView {
  label: string;
  /** Single value for native rows; undefined when the row carries fields instead. */
  value: unknown;
  fields: Array<[string, unknown]>;
  source: string | null;
  syncedAt: string | null;
}

export function toEvidenceView(row: RawEvidenceRow): EvidenceView {
  const source = [row.source_system, row.source_id].filter(Boolean).join(':');
  return {
    label: row.label,
    value: row.value,
    fields: row.fields ? Object.entries(row.fields) : [],
    source: source || null,
    syncedAt: row.synced_at ?? null,
  };
}
