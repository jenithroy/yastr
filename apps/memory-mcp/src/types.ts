import { z } from 'zod';

export const MemoryKindSchema = z.enum([
  'fact',
  'preference',
  'decision',
  'procedure',
  'insight',
  'entity',
]);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const MemoryStatusSchema = z.enum(['active', 'superseded', 'forgotten']);
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

export const MemoryRelationSchema = z.enum([
  'SUPERSEDES',
  'EXTENDS',
  'DERIVED_FROM',
  'RELATES_TO',
]);
export type MemoryRelation = z.infer<typeof MemoryRelationSchema>;

export interface RawEpisodeRecord {
  id: string;
  source: string;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
  dreamed: boolean;
  dreamed_at: string | null;
}

export interface MemoryRecord {
  id: string;
  content: string;
  kind: MemoryKind;
  tags: string[];
  confidence: number;
  status: MemoryStatus;
  embedding: number[];
  source_episode_id: string | null;
  created_at: string;
  updated_at: string;
  forgotten_reason: string | null;
}

export interface MemoryEdgeRecord {
  edge_id: string;
  from_id: string;
  to_id: string;
  relation: MemoryRelation;
  rationale: string;
  created_at: string;
}

export interface PublicMemory {
  id: string;
  content: string;
  kind: MemoryKind;
  tags: string[];
  confidence: number;
  status: MemoryStatus;
  source_episode_id: string | null;
  created_at: string;
  updated_at: string;
  forgotten_reason: string | null;
}

export interface MemorySearchMatch extends PublicMemory {
  score: number;
  semantic_score: number;
  lexical_score: number;
  related?: Array<{
    memory: PublicMemory;
    relation: MemoryRelation;
    direction: 'out' | 'in';
  }>;
}

export interface MemoryNeighborhood {
  memory: PublicMemory;
  edges: MemoryEdgeRecord[];
  neighbors: PublicMemory[];
  source_episodes: Array<{
    id: string;
    source: string;
    title: string;
    created_at: string;
  }>;
}

export interface MemoryStats {
  engine: 'ladybugdb';
  engine_version: string;
  db_path: string;
  memories: {
    active: number;
    superseded: number;
    forgotten: number;
    total: number;
  };
  episodes: {
    pending: number;
    dreamed: number;
    total: number;
  };
  edges_total: number;
}

/**
 * The 5 strict dreaming consolidation operations emitted by the local LLM.
 * Returning `{ operations: [] }` (no-op) is explicitly encouraged when a chunk
 * carries no durable signal beyond existing active memories.
 */
export const DreamOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('new'),
    content: z.string().trim().min(4).max(1200),
    kind: MemoryKindSchema.optional().default('fact'),
    tags: z.array(z.string().trim().min(1).max(40)).max(8).optional().default([]),
    confidence: z.number().min(0).max(1).optional().default(0.85),
    rationale: z.string().trim().max(400).optional().default(''),
  }),
  z.object({
    op: z.literal('update'),
    target_id: z.string().trim().min(1).max(80),
    content: z.string().trim().min(4).max(1200),
    kind: MemoryKindSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
    confidence: z.number().min(0).max(1).optional().default(0.9),
    rationale: z.string().trim().max(400).optional().default(''),
  }),
  z.object({
    op: z.literal('extend'),
    target_id: z.string().trim().min(1).max(80),
    content: z.string().trim().min(4).max(1200),
    tags: z.array(z.string().trim().min(1).max(40)).max(8).optional().default([]),
    confidence: z.number().min(0).max(1).optional(),
    rationale: z.string().trim().max(400).optional().default(''),
  }),
  z.object({
    op: z.literal('derive'),
    source_ids: z.array(z.string().trim().min(1).max(80)).min(1).max(10),
    content: z.string().trim().min(4).max(1200),
    kind: MemoryKindSchema.optional().default('insight'),
    tags: z.array(z.string().trim().min(1).max(40)).max(8).optional().default([]),
    confidence: z.number().min(0).max(1).optional().default(0.8),
    rationale: z.string().trim().max(400).optional().default(''),
  }),
  z.object({
    op: z.literal('forget'),
    target_id: z.string().trim().min(1).max(80),
    reason: z.string().trim().min(3).max(400),
  }),
]);

export type DreamOperation = z.infer<typeof DreamOperationSchema>;

export const DreamResponseSchema = z.object({
  operations: z.array(DreamOperationSchema).max(12),
});

export type DreamResponse = z.infer<typeof DreamResponseSchema>;

export interface AppliedDreamOperation {
  op: DreamOperation['op'];
  episode_id: string;
  chunk_index: number;
  memory_id?: string;
  target_id?: string;
  source_ids?: string[];
  status: 'applied' | 'would_apply' | 'skipped_invalid_target';
  detail: string;
}

export interface DreamReport {
  dry_run: boolean;
  episodes_processed: number;
  chunks_processed: number;
  noop_chunks: number;
  counts: {
    new: number;
    update: number;
    extend: number;
    derive: number;
    forget: number;
    skipped_invalid: number;
  };
  applied_operations: AppliedDreamOperation[];
  duration_ms: number;
}
