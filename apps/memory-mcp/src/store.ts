import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Connection as LbugConnection,
  Database as LbugDatabase,
  QueryResult as LbugQueryResult,
} from '@ladybugdb/core';
import type {
  MemoryEdgeRecord,
  MemoryKind,
  MemoryNeighborhood,
  MemoryRecord,
  MemoryRelation,
  MemorySearchMatch,
  MemoryStats,
  MemoryStatus,
  PublicMemory,
  RawEpisodeRecord,
} from './types.js';

type LbugModule = typeof import('@ladybugdb/core');
let lbugModulePromise: Promise<LbugModule> | null = null;

async function loadLadybug(): Promise<LbugModule> {
  if (!lbugModulePromise) {
    lbugModulePromise = (async () => {
      if (process.platform === 'win32') {
        const currentPath = process.env.PATH ?? '';
        const dllDirs = [
          'C:\\Program Files\\Git\\mingw64\\bin',
          'C:\\Program Files\\OpenSSL-Win64\\bin',
          'C:\\OpenSSL-Win64\\bin',
        ].filter((dir) => fs.existsSync(dir) && !currentPath.toLowerCase().includes(dir.toLowerCase()));
        if (dllDirs.length > 0) {
          process.env.PATH = `${dllDirs.join(';')};${currentPath}`;
        }
      }
      return import('@ladybugdb/core');
    })();
  }
  return lbugModulePromise;
}

export class MemoryStoreError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryStoreError';
  }
}

export function defaultMemoryDbPath(): string {
  if (process.env.MEMORY_DB_PATH?.trim()) {
    return process.env.MEMORY_DB_PATH.trim();
  }
  return path.join(os.homedir(), '.yastr-memory', 'memory.lbug');
}

function makeId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

function unwrapSingle(res: LbugQueryResult | LbugQueryResult[]): LbugQueryResult {
  return Array.isArray(res) ? res[0]! : res;
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const out = new Set<string>();
  for (const t of tags) {
    const clean = t.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 40);
    if (clean) out.add(clean);
  }
  return Array.from(out).slice(0, 12);
}

export function toPublicMemory(m: MemoryRecord): PublicMemory {
  return {
    id: m.id,
    content: m.content,
    kind: m.kind,
    tags: m.tags,
    confidence: m.confidence,
    status: m.status,
    source_episode_id: m.source_episode_id,
    created_at: m.created_at,
    updated_at: m.updated_at,
    forgotten_reason: m.forgotten_reason,
  };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function tokenize(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[a-z0-9_./-]{2,}/g) ?? [];
  return new Set(matches);
}

export function lexicalSimilarity(query: string, candidateText: string, tags: string[]): number {
  const qTokens = tokenize(query);
  if (qTokens.size === 0) return 0;
  const cTokens = tokenize(`${candidateText} ${tags.join(' ')}`);
  if (cTokens.size === 0) return 0;
  let hits = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) hits++;
  }
  return hits / qTokens.size;
}

const DISALLOWED_CYPHER_KEYWORDS =
  /\b(CREATE|SET|DELETE|DETACH|MERGE|DROP|ALTER|COPY|ATTACH|LOAD|INSTALL|EXPORT|IMPORT|CALL|USE|BEGIN|COMMIT|ROLLBACK|COMMENT|MACRO|TRANSACTION|READ_CSV|READ_PARQUET|READ_JSON|GLOB|SCAN_)\b/i;

function validateReadOnlyCypher(rawCypher: string): string {
  const trimmed = rawCypher.trim();
  if (!trimmed) throw new MemoryStoreError(400, 'Cypher query cannot be empty');
  if (trimmed.length > 4000) {
    throw new MemoryStoreError(400, 'Cypher query exceeds maximum length (4,000 characters)');
  }
  const stripped = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\r\n]*/g, ' ')
    .replace(/;\s*$/, '')
    .trim();
  if (stripped.includes(';')) {
    throw new MemoryStoreError(400, 'Only a single Cypher statement is permitted per request');
  }
  const noLiterals = stripped
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
  const m = DISALLOWED_CYPHER_KEYWORDS.exec(noLiterals);
  if (m) {
    throw new MemoryStoreError(
      403,
      `Forbidden Cypher clause "${(m[1] ?? '').toUpperCase()}": only read-only queries are allowed`,
    );
  }
  return stripped;
}

function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value.toString();
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => toJsonSafe(v));
  if (value instanceof Map) {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of value.entries()) obj[String(k)] = toJsonSafe(v);
    return obj;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '_id' || k === '_src' || k === '_dst' || k === 'embedding_json') continue;
      out[k] = toJsonSafe(v);
    }
    return out;
  }
  return value;
}

function rowToMemory(raw: Record<string, unknown>): MemoryRecord {
  return {
    id: String(raw.id ?? ''),
    content: String(raw.content ?? ''),
    kind: (String(raw.kind ?? 'fact') as MemoryKind) || 'fact',
    tags: parseJsonArray<string>(raw.tags_json),
    confidence: Number(raw.confidence ?? 0.8),
    status: (String(raw.status ?? 'active') as MemoryStatus) || 'active',
    embedding: parseJsonArray<number>(raw.embedding_json),
    source_episode_id:
      typeof raw.source_episode_id === 'string' && raw.source_episode_id.length > 0
        ? raw.source_episode_id
        : null,
    created_at: String(raw.created_at ?? ''),
    updated_at: String(raw.updated_at ?? ''),
    forgotten_reason:
      typeof raw.forgotten_reason === 'string' && raw.forgotten_reason.length > 0
        ? raw.forgotten_reason
        : null,
  };
}

function rowToEpisode(raw: Record<string, unknown>): RawEpisodeRecord {
  return {
    id: String(raw.id ?? ''),
    source: String(raw.source ?? 'chat'),
    title: String(raw.title ?? ''),
    content: String(raw.content ?? ''),
    metadata: parseJsonObject(raw.metadata_json),
    created_at: String(raw.created_at ?? ''),
    dreamed: Boolean(raw.dreamed),
    dreamed_at:
      typeof raw.dreamed_at === 'string' && raw.dreamed_at.length > 0 ? raw.dreamed_at : null,
  };
}

/**
 * Persistent LadybugDB graph store for local episodic logs + consolidated semantic memories.
 * Stores RawEpisode nodes, Memory nodes (with vector embeddings & soft-delete status),
 * MEMORY_EDGE relations (SUPERSEDES, EXTENDS, DERIVED_FROM, RELATES_TO), and SOURCED_FROM provenance.
 */
export class LadybugMemoryStore {
  private db: LbugDatabase | null = null;
  private conn: LbugConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private opQueue: Promise<unknown> = Promise.resolve();
  private version = 'unknown';

  constructor(
    public readonly dbPath: string = defaultMemoryDbPath(),
    private readonly queryTimeoutMs = 5000,
  ) {}

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.catch(() => undefined).then(fn);
    this.opQueue = next;
    return next;
  }

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const lbug = await loadLadybug();
        this.version = lbug.Database.getVersion();
        if (this.dbPath !== ':memory:') {
          fs.mkdirSync(path.dirname(path.resolve(this.dbPath)), { recursive: true });
        }
        const db = new lbug.Database(this.dbPath);
        const conn = new lbug.Connection(db, 2);
        conn.setQueryTimeout(this.queryTimeoutMs);

        await conn.query(`
          CREATE NODE TABLE IF NOT EXISTS RawEpisode(
            id STRING,
            source STRING,
            title STRING,
            content STRING,
            metadata_json STRING,
            created_at STRING,
            dreamed BOOLEAN,
            dreamed_at STRING,
            PRIMARY KEY (id)
          )
        `);
        await conn.query(`
          CREATE NODE TABLE IF NOT EXISTS Memory(
            id STRING,
            content STRING,
            kind STRING,
            tags_json STRING,
            confidence DOUBLE,
            status STRING,
            embedding_json STRING,
            source_episode_id STRING,
            created_at STRING,
            updated_at STRING,
            forgotten_reason STRING,
            PRIMARY KEY (id)
          )
        `);
        await conn.query(`
          CREATE REL TABLE IF NOT EXISTS MEMORY_EDGE(
            FROM Memory TO Memory,
            edge_id STRING,
            relation STRING,
            rationale STRING,
            created_at STRING
          )
        `);
        await conn.query(`
          CREATE REL TABLE IF NOT EXISTS SOURCED_FROM(
            FROM Memory TO RawEpisode,
            created_at STRING
          )
        `);

        this.db = db;
        this.conn = conn;
      })();
    }
    return this.initPromise;
  }

  private async getConn(): Promise<LbugConnection> {
    await this.init();
    if (!this.conn) throw new MemoryStoreError(500, 'LadybugDB connection is closed');
    return this.conn;
  }

  async logRawEpisode(input: {
    source?: string;
    title?: string;
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<RawEpisodeRecord> {
    const content = input.content.trim();
    if (!content) {
      throw new MemoryStoreError(400, 'Episode content cannot be empty');
    }
    return this.serialize(async () => {
      const conn = await this.getConn();
      const id = makeId('ep');
      const now = new Date().toISOString();
      const source = (input.source?.trim() || 'chat').slice(0, 48);
      const title = (input.title?.trim() || content.slice(0, 72)).slice(0, 160);
      const metadata = input.metadata ?? {};

      const stmt = await conn.prepare(`
        CREATE (:RawEpisode {
          id: $id,
          source: $source,
          title: $title,
          content: $content,
          metadata_json: $metadata_json,
          created_at: $created_at,
          dreamed: false,
          dreamed_at: ''
        })
      `);
      const res = unwrapSingle(
        await conn.execute(stmt, {
          id,
          source,
          title,
          content,
          metadata_json: JSON.stringify(metadata),
          created_at: now,
        }),
      );
      res.close();

      return {
        id,
        source,
        title,
        content,
        metadata,
        created_at: now,
        dreamed: false,
        dreamed_at: null,
      };
    });
  }

  async listUndreamedEpisodes(limit = 50): Promise<RawEpisodeRecord[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 500);
    return this.serialize(async () => {
      const conn = await this.getConn();
      const stmt = await conn.prepare(`
        MATCH (e:RawEpisode)
        WHERE e.dreamed = false
        RETURN e AS ep
        ORDER BY e.created_at ASC
        LIMIT ${safeLimit}
      `);
      const res = unwrapSingle(await conn.execute(stmt, {}));
      const rows = await res.getAll();
      res.close();
      return rows.map((r) => rowToEpisode(r.ep as Record<string, unknown>));
    });
  }

  async markEpisodeDreamed(episodeId: string): Promise<void> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const now = new Date().toISOString();
      const stmt = await conn.prepare(`
        MATCH (e:RawEpisode {id: $id})
        SET e.dreamed = true, e.dreamed_at = $now
      `);
      const res = unwrapSingle(await conn.execute(stmt, { id: episodeId, now }));
      res.close();
    });
  }

  async createMemory(input: {
    content: string;
    kind: MemoryKind;
    tags?: string[];
    confidence?: number;
    embedding?: number[];
    source_episode_id?: string | null;
  }): Promise<MemoryRecord> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const id = makeId('mem');
      const now = new Date().toISOString();
      const tags = normalizeTags(input.tags);
      const confidence = Math.min(Math.max(input.confidence ?? 0.85, 0), 1);
      const embedding = input.embedding ?? [];
      const sourceEpisodeId = input.source_episode_id ?? '';

      const stmt = await conn.prepare(`
        CREATE (:Memory {
          id: $id,
          content: $content,
          kind: $kind,
          tags_json: $tags_json,
          confidence: $confidence,
          status: 'active',
          embedding_json: $embedding_json,
          source_episode_id: $source_episode_id,
          created_at: $created_at,
          updated_at: $updated_at,
          forgotten_reason: ''
        })
      `);
      const res = unwrapSingle(
        await conn.execute(stmt, {
          id,
          content: input.content.trim(),
          kind: input.kind,
          tags_json: JSON.stringify(tags),
          confidence,
          embedding_json: JSON.stringify(embedding),
          source_episode_id: sourceEpisodeId,
          created_at: now,
          updated_at: now,
        }),
      );
      res.close();

      if (sourceEpisodeId) {
        await this.linkMemoryToEpisodeUnlocked(conn, id, sourceEpisodeId, now);
      }

      return {
        id,
        content: input.content.trim(),
        kind: input.kind,
        tags,
        confidence,
        status: 'active',
        embedding,
        source_episode_id: sourceEpisodeId || null,
        created_at: now,
        updated_at: now,
        forgotten_reason: null,
      };
    });
  }

  private async linkMemoryToEpisodeUnlocked(
    conn: LbugConnection,
    memoryId: string,
    episodeId: string,
    now: string,
  ): Promise<void> {
    const stmt = await conn.prepare(`
      MATCH (m:Memory {id: $memory_id}), (e:RawEpisode {id: $episode_id})
      CREATE (m)-[:SOURCED_FROM {created_at: $now}]->(e)
    `);
    const res = unwrapSingle(
      await conn.execute(stmt, { memory_id: memoryId, episode_id: episodeId, now }),
    );
    res.close();
  }

  private async createEdgeUnlocked(
    conn: LbugConnection,
    fromId: string,
    toId: string,
    relation: MemoryRelation,
    rationale: string,
    now: string,
  ): Promise<MemoryEdgeRecord> {
    const edgeId = makeId('medge');
    const stmt = await conn.prepare(`
      MATCH (a:Memory {id: $from_id}), (b:Memory {id: $to_id})
      CREATE (a)-[:MEMORY_EDGE {
        edge_id: $edge_id,
        relation: $relation,
        rationale: $rationale,
        created_at: $created_at
      }]->(b)
    `);
    const res = unwrapSingle(
      await conn.execute(stmt, {
        from_id: fromId,
        to_id: toId,
        edge_id: edgeId,
        relation,
        rationale: rationale.slice(0, 400),
        created_at: now,
      }),
    );
    res.close();
    return {
      edge_id: edgeId,
      from_id: fromId,
      to_id: toId,
      relation,
      rationale: rationale.slice(0, 400),
      created_at: now,
    };
  }

  async updateMemorySupersede(input: {
    target_id: string;
    content: string;
    kind?: MemoryKind;
    tags?: string[];
    confidence?: number;
    embedding?: number[];
    rationale?: string;
    source_episode_id?: string | null;
  }): Promise<{ new_memory: MemoryRecord; superseded_id: string } | null> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const target = await this.getMemoryUnlocked(conn, input.target_id);
      if (!target || target.status !== 'active') return null;

      const id = makeId('mem');
      const now = new Date().toISOString();
      const mergedTags = normalizeTags(input.tags ?? target.tags);
      const kind = input.kind ?? target.kind;
      const confidence = Math.min(Math.max(input.confidence ?? 0.9, 0), 1);
      const embedding = input.embedding ?? [];
      const sourceEpisodeId = input.source_episode_id ?? '';

      // 1. Mark previous memory superseded (preserving full lineage)
      const supStmt = await conn.prepare(`
        MATCH (m:Memory {id: $id})
        SET m.status = 'superseded', m.updated_at = $now
      `);
      unwrapSingle(await conn.execute(supStmt, { id: target.id, now })).close();

      // 2. Insert replacement active memory
      const insStmt = await conn.prepare(`
        CREATE (:Memory {
          id: $id,
          content: $content,
          kind: $kind,
          tags_json: $tags_json,
          confidence: $confidence,
          status: 'active',
          embedding_json: $embedding_json,
          source_episode_id: $source_episode_id,
          created_at: $created_at,
          updated_at: $updated_at,
          forgotten_reason: ''
        })
      `);
      unwrapSingle(
        await conn.execute(insStmt, {
          id,
          content: input.content.trim(),
          kind,
          tags_json: JSON.stringify(mergedTags),
          confidence,
          embedding_json: JSON.stringify(embedding),
          source_episode_id: sourceEpisodeId,
          created_at: now,
          updated_at: now,
        }),
      ).close();

      // 3. Connect SUPERSEDES edge + episode provenance
      await this.createEdgeUnlocked(
        conn,
        id,
        target.id,
        'SUPERSEDES',
        input.rationale || 'Updated during dreaming consolidation',
        now,
      );
      if (sourceEpisodeId) {
        await this.linkMemoryToEpisodeUnlocked(conn, id, sourceEpisodeId, now);
      }

      return {
        superseded_id: target.id,
        new_memory: {
          id,
          content: input.content.trim(),
          kind,
          tags: mergedTags,
          confidence,
          status: 'active',
          embedding,
          source_episode_id: sourceEpisodeId || null,
          created_at: now,
          updated_at: now,
          forgotten_reason: null,
        },
      };
    });
  }

  async extendMemory(input: {
    target_id: string;
    content: string;
    tags?: string[];
    confidence?: number;
    embedding?: number[];
    source_episode_id?: string | null;
  }): Promise<MemoryRecord | null> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const target = await this.getMemoryUnlocked(conn, input.target_id);
      if (!target || target.status !== 'active') return null;

      const now = new Date().toISOString();
      const mergedTags = normalizeTags([...target.tags, ...(input.tags ?? [])]);
      const confidence = Math.min(Math.max(input.confidence ?? target.confidence, 0), 1);
      const embedding = input.embedding && input.embedding.length > 0 ? input.embedding : target.embedding;
      const nextContent = input.content.trim();

      const stmt = await conn.prepare(`
        MATCH (m:Memory {id: $id})
        SET m.content = $content,
            m.tags_json = $tags_json,
            m.confidence = $confidence,
            m.embedding_json = $embedding_json,
            m.updated_at = $now
      `);
      unwrapSingle(
        await conn.execute(stmt, {
          id: target.id,
          content: nextContent,
          tags_json: JSON.stringify(mergedTags),
          confidence,
          embedding_json: JSON.stringify(embedding),
          now,
        }),
      ).close();

      if (input.source_episode_id) {
        await this.linkMemoryToEpisodeUnlocked(conn, target.id, input.source_episode_id, now);
      }

      return {
        ...target,
        content: nextContent,
        tags: mergedTags,
        confidence,
        embedding,
        updated_at: now,
      };
    });
  }

  async deriveMemory(input: {
    source_ids: string[];
    content: string;
    kind?: MemoryKind;
    tags?: string[];
    confidence?: number;
    embedding?: number[];
    rationale?: string;
    source_episode_id?: string | null;
  }): Promise<{ memory: MemoryRecord; linked_source_ids: string[] } | null> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const validSourceIds: string[] = [];
      for (const sid of new Set(input.source_ids)) {
        const existing = await this.getMemoryUnlocked(conn, sid);
        if (existing && existing.status === 'active') {
          validSourceIds.push(existing.id);
        }
      }
      if (validSourceIds.length === 0) return null;

      const id = makeId('mem');
      const now = new Date().toISOString();
      const tags = normalizeTags(input.tags);
      const kind = input.kind ?? 'insight';
      const confidence = Math.min(Math.max(input.confidence ?? 0.8, 0), 1);
      const embedding = input.embedding ?? [];
      const sourceEpisodeId = input.source_episode_id ?? '';

      const insStmt = await conn.prepare(`
        CREATE (:Memory {
          id: $id,
          content: $content,
          kind: $kind,
          tags_json: $tags_json,
          confidence: $confidence,
          status: 'active',
          embedding_json: $embedding_json,
          source_episode_id: $source_episode_id,
          created_at: $created_at,
          updated_at: $updated_at,
          forgotten_reason: ''
        })
      `);
      unwrapSingle(
        await conn.execute(insStmt, {
          id,
          content: input.content.trim(),
          kind,
          tags_json: JSON.stringify(tags),
          confidence,
          embedding_json: JSON.stringify(embedding),
          source_episode_id: sourceEpisodeId,
          created_at: now,
          updated_at: now,
        }),
      ).close();

      for (const sid of validSourceIds) {
        await this.createEdgeUnlocked(
          conn,
          id,
          sid,
          'DERIVED_FROM',
          input.rationale || 'Synthesized during dreaming consolidation',
          now,
        );
      }
      if (sourceEpisodeId) {
        await this.linkMemoryToEpisodeUnlocked(conn, id, sourceEpisodeId, now);
      }

      return {
        linked_source_ids: validSourceIds,
        memory: {
          id,
          content: input.content.trim(),
          kind,
          tags,
          confidence,
          status: 'active',
          embedding,
          source_episode_id: sourceEpisodeId || null,
          created_at: now,
          updated_at: now,
          forgotten_reason: null,
        },
      };
    });
  }

  async forgetMemory(targetId: string, reason: string): Promise<MemoryRecord | null> {
    return this.serialize(async () => {
      const conn = await this.getConn();
      const target = await this.getMemoryUnlocked(conn, targetId);
      if (!target || target.status !== 'active') return null;

      const now = new Date().toISOString();
      const cleanReason = reason.trim().slice(0, 400);
      const stmt = await conn.prepare(`
        MATCH (m:Memory {id: $id})
        SET m.status = 'forgotten', m.forgotten_reason = $reason, m.updated_at = $now
      `);
      unwrapSingle(await conn.execute(stmt, { id: target.id, reason: cleanReason, now })).close();

      return {
        ...target,
        status: 'forgotten',
        forgotten_reason: cleanReason,
        updated_at: now,
      };
    });
  }

  private async getMemoryUnlocked(conn: LbugConnection, id: string): Promise<MemoryRecord | null> {
    const stmt = await conn.prepare(`MATCH (m:Memory {id: $id}) RETURN m AS mem LIMIT 1`);
    const res = unwrapSingle(await conn.execute(stmt, { id }));
    const rows = await res.getAll();
    res.close();
    if (rows.length === 0) return null;
    return rowToMemory(rows[0]!.mem as Record<string, unknown>);
  }

  async listActiveMemories(limit = 1000): Promise<MemoryRecord[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 5000);
    return this.serialize(async () => {
      const conn = await this.getConn();
      const stmt = await conn.prepare(`
        MATCH (m:Memory)
        WHERE m.status = 'active'
        RETURN m AS mem
        ORDER BY m.updated_at DESC
        LIMIT ${safeLimit}
      `);
      const res = unwrapSingle(await conn.execute(stmt, {}));
      const rows = await res.getAll();
      res.close();
      return rows.map((r) => rowToMemory(r.mem as Record<string, unknown>));
    });
  }

  /**
   * Hybrid vector cosine + lexical overlap search over active memories,
   * optionally expanding each hit's 1..2 hop LadybugDB graph neighborhood.
   */
  async searchActiveMemories(input: {
    query: string;
    query_embedding?: number[];
    top_k?: number;
    kind?: MemoryKind;
    tag?: string;
    expand_hops?: number;
  }): Promise<MemorySearchMatch[]> {
    const topK = Math.min(Math.max(Math.trunc(input.top_k ?? 10), 1), 50);
    const expandHops = Math.min(Math.max(Math.trunc(input.expand_hops ?? 0), 0), 2);
    const active = await this.listActiveMemories(2000);
    const queryVec = input.query_embedding ?? [];
    const hasQueryVec = queryVec.length > 0;
    const tagFilter = input.tag?.trim().toLowerCase();

    const scored: MemorySearchMatch[] = [];
    for (const m of active) {
      if (input.kind && m.kind !== input.kind) continue;
      if (tagFilter && !m.tags.includes(tagFilter)) continue;

      const lex = lexicalSimilarity(input.query, m.content, m.tags);
      const sem =
        hasQueryVec && m.embedding.length === queryVec.length
          ? Math.max(0, cosineSimilarity(queryVec, m.embedding))
          : 0;
      const combined = hasQueryVec && m.embedding.length === queryVec.length
        ? sem * 0.8 + lex * 0.2
        : lex;

      scored.push({
        ...toPublicMemory(m),
        score: Number(combined.toFixed(4)),
        semantic_score: Number(sem.toFixed(4)),
        lexical_score: Number(lex.toFixed(4)),
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.updated_at.localeCompare(a.updated_at);
    });

    const hits = scored.slice(0, topK);

    if (expandHops > 0 && hits.length > 0) {
      await this.serialize(async () => {
        const conn = await this.getConn();
        const edgeStmt = await conn.prepare(`
          MATCH (a:Memory)-[r:MEMORY_EDGE]->(b:Memory)
          WHERE a.id = $id OR b.id = $id
          RETURN a AS src, b AS dst, r.relation AS relation
          LIMIT 12
        `);
        for (const hit of hits) {
          const res = unwrapSingle(await conn.execute(edgeStmt, { id: hit.id }));
          const rows = await res.getAll();
          res.close();
          hit.related = rows.map((row) => {
            const src = rowToMemory(row.src as Record<string, unknown>);
            const dst = rowToMemory(row.dst as Record<string, unknown>);
            const isOut = src.id === hit.id;
            return {
              memory: toPublicMemory(isOut ? dst : src),
              relation: String(row.relation ?? 'RELATES_TO') as MemoryRelation,
              direction: isOut ? 'out' : 'in',
            };
          });
        }
      });
    }

    return hits;
  }

  async getMemoryNeighborhood(memoryId: string, maxHops = 2): Promise<MemoryNeighborhood | null> {
    const safeHops = Math.min(Math.max(Math.trunc(maxHops), 1), 3);
    return this.serialize(async () => {
      const conn = await this.getConn();
      const root = await this.getMemoryUnlocked(conn, memoryId);
      if (!root) return null;

      const pathStmt = await conn.prepare(`
        MATCH p = (a:Memory {id: $id})-[e:MEMORY_EDGE* SHORTEST 1..${safeHops}]-(b:Memory)
        WHERE a.id <> b.id
        RETURN b AS neighbor
        LIMIT 30
      `);
      const pathRes = unwrapSingle(await conn.execute(pathStmt, { id: memoryId }));
      const pathRows = await pathRes.getAll();
      pathRes.close();

      const neighborMap = new Map<string, PublicMemory>();
      for (const row of pathRows) {
        const mem = rowToMemory(row.neighbor as Record<string, unknown>);
        neighborMap.set(mem.id, toPublicMemory(mem));
      }

      const visibleIds = new Set<string>([root.id, ...neighborMap.keys()]);
      const edgeStmt = await conn.prepare(`
        MATCH (a:Memory)-[r:MEMORY_EDGE]->(b:Memory)
        RETURN a.id AS from_id, b.id AS to_id, r.edge_id AS edge_id, r.relation AS relation, r.rationale AS rationale, r.created_at AS created_at
      `);
      const edgeRes = unwrapSingle(await conn.execute(edgeStmt, {}));
      const edgeRows = await edgeRes.getAll();
      edgeRes.close();

      const edges: MemoryEdgeRecord[] = [];
      for (const er of edgeRows) {
        const fromId = String(er.from_id ?? '');
        const toId = String(er.to_id ?? '');
        if (!visibleIds.has(fromId) || !visibleIds.has(toId)) continue;
        edges.push({
          edge_id: String(er.edge_id ?? ''),
          from_id: fromId,
          to_id: toId,
          relation: String(er.relation ?? 'RELATES_TO') as MemoryRelation,
          rationale: String(er.rationale ?? ''),
          created_at: String(er.created_at ?? ''),
        });
      }

      const epStmt = await conn.prepare(`
        MATCH (m:Memory {id: $id})-[:SOURCED_FROM]->(e:RawEpisode)
        RETURN e.id AS id, e.source AS source, e.title AS title, e.created_at AS created_at
        ORDER BY e.created_at DESC
        LIMIT 10
      `);
      const epRes = unwrapSingle(await conn.execute(epStmt, { id: memoryId }));
      const epRows = await epRes.getAll();
      epRes.close();

      return {
        memory: toPublicMemory(root),
        edges,
        neighbors: Array.from(neighborMap.values()),
        source_episodes: epRows.map((er) => ({
          id: String(er.id ?? ''),
          source: String(er.source ?? ''),
          title: String(er.title ?? ''),
          created_at: String(er.created_at ?? ''),
        })),
      };
    });
  }

  async runReadOnlyCypher(
    rawCypher: string,
    limit = 50,
  ): Promise<{
    engine: 'ladybugdb';
    engine_version: string;
    columns: string[];
    rows: Record<string, unknown>[];
    row_count: number;
    truncated: boolean;
    query_ms: number;
  }> {
    const cypher = validateReadOnlyCypher(rawCypher);
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
    return this.serialize(async () => {
      const conn = await this.getConn();
      const started = Date.now();
      const stmt = await conn.prepare(cypher);
      if (!stmt.isSuccess()) {
        throw new MemoryStoreError(400, stmt.getErrorMessage() || 'Cypher query error');
      }
      if (!stmt.isReadOnly()) {
        throw new MemoryStoreError(403, 'Forbidden: only read-only Cypher queries are permitted');
      }
      const res = unwrapSingle(await conn.execute(stmt, {}));
      try {
        const columns = await res.getColumnNames();
        const allRows = await res.getAll();
        const truncated = allRows.length > safeLimit;
        const rows = allRows.slice(0, safeLimit).map((row) => {
          const clean: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            clean[k] = toJsonSafe(v);
          }
          return clean;
        });
        return {
          engine: 'ladybugdb',
          engine_version: this.version,
          columns,
          rows,
          row_count: rows.length,
          truncated,
          query_ms: Date.now() - started,
        };
      } finally {
        res.close();
      }
    });
  }

  async getStats(): Promise<MemoryStats> {
    return this.serialize(async () => {
      const conn = await this.getConn();

      const memRes = unwrapSingle(
        await conn.query(`MATCH (m:Memory) RETURN m.status AS status, COUNT(*) AS cnt`),
      );
      const memRows = await memRes.getAll();
      memRes.close();

      let active = 0;
      let superseded = 0;
      let forgotten = 0;
      for (const r of memRows) {
        const count = Number(r.cnt ?? 0);
        if (r.status === 'active') active = count;
        else if (r.status === 'superseded') superseded = count;
        else if (r.status === 'forgotten') forgotten = count;
      }

      const epRes = unwrapSingle(
        await conn.query(`MATCH (e:RawEpisode) RETURN e.dreamed AS dreamed, COUNT(*) AS cnt`),
      );
      const epRows = await epRes.getAll();
      epRes.close();

      let pending = 0;
      let dreamed = 0;
      for (const r of epRows) {
        const count = Number(r.cnt ?? 0);
        if (r.dreamed === true) dreamed = count;
        else pending = count;
      }

      const edgeRes = unwrapSingle(
        await conn.query(`MATCH (:Memory)-[r:MEMORY_EDGE]->(:Memory) RETURN COUNT(r) AS cnt`),
      );
      const edgeRows = await edgeRes.getAll();
      edgeRes.close();

      return {
        engine: 'ladybugdb',
        engine_version: this.version,
        db_path: this.dbPath,
        memories: {
          active,
          superseded,
          forgotten,
          total: active + superseded + forgotten,
        },
        episodes: {
          pending,
          dreamed,
          total: pending + dreamed,
        },
        edges_total: Number(edgeRows[0]?.cnt ?? 0),
      };
    });
  }

  async close(): Promise<void> {
    await this.serialize(async () => {
      if (this.conn) {
        await this.conn.close().catch(() => undefined);
        this.conn = null;
      }
      if (this.db) {
        await this.db.close().catch(() => undefined);
        this.db = null;
      }
      this.initPromise = null;
    });
  }
}
