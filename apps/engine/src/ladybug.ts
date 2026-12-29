import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Connection as LbugConnection,
  Database as LbugDatabase,
  QueryResult as LbugQueryResult,
} from '@ladybugdb/core';

export interface GraphSnapshotNode {
  id: string;
  entity_type: string;
  label: string;
  subtitle: string;
  badge?: string;
  status?: string;
  rep_code?: string;
  traversable: boolean;
  properties: Record<string, unknown>;
}

export interface GraphSnapshotEdge {
  edge_id: string;
  from_id: string;
  to_id: string;
  link_type: string;
  kind: 'compiled' | 'custom';
}

export interface GraphSnapshotInput {
  nodes: GraphSnapshotNode[];
  edges: GraphSnapshotEdge[];
}

export interface LadybugTraversalNode {
  id: string;
  type: string;
  label: string;
  subtitle: string;
  badge?: string;
  status?: string;
  traversable: boolean;
  hop_distance?: number;
  properties: Record<string, unknown>;
}

export interface LadybugTraversalEdge {
  id: string;
  from_id: string;
  to_id: string;
  link_type: string;
  kind: 'compiled' | 'custom';
}

export interface LadybugTraverseRequest {
  entity_id: string;
  max_hops?: number;
  allowed_types?: string[];
  rep_code?: string | null;
  max_nodes?: number;
}

export interface LadybugTraverseResponse {
  engine: 'ladybugdb';
  engine_version: string;
  max_hops: number;
  root: LadybugTraversalNode;
  nodes: LadybugTraversalNode[];
  edges: LadybugTraversalEdge[];
}

export interface LadybugShortestPathRequest {
  from_id: string;
  to_id: string;
  max_hops?: number;
  allowed_types?: string[];
  rep_code?: string | null;
}

export interface LadybugShortestPathResponse {
  engine: 'ladybugdb';
  engine_version: string;
  found: boolean;
  hop_count: number;
  nodes: LadybugTraversalNode[];
  edges: LadybugTraversalEdge[];
}

export interface LadybugCypherResponse {
  engine: 'ladybugdb';
  engine_version: string;
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
  query_ms: number;
}

export interface LadybugSyncResponse {
  engine: 'ladybugdb';
  engine_version: string;
  company_id: string;
  synced: boolean;
  cached: boolean;
  node_count: number;
  edge_count: number;
  version_hash: string;
}

export class LadybugQueryError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LadybugQueryError';
  }
}

type LbugModule = typeof import('@ladybugdb/core');
let lbugModulePromise: Promise<LbugModule> | null = null;

/**
 * Dynamically loads `@ladybugdb/core`.
 * On Windows, the prebuilt `@ladybugdb/core-win32-x64` binary links OpenSSL 3
 * (`libcrypto-3-x64.dll` / `libssl-3-x64.dll`); if those DLLs live in a standard
 * Git-for-Windows or OpenSSL installation not yet on PATH, prepend them automatically
 * before dlopen so local dev and tests work with zero manual PATH tweaks.
 */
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

const DISALLOWED_CYPHER_KEYWORDS =
  /\b(CREATE|SET|DELETE|DETACH|MERGE|DROP|ALTER|COPY|ATTACH|DETACH|LOAD|INSTALL|EXPORT|IMPORT|CALL|USE|BEGIN|COMMIT|ROLLBACK|COMMENT|MACRO|TRANSACTION|READ_CSV|READ_PARQUET|READ_JSON|GLOB|SCAN_)\b/i;

const REP_SCOPED_ENTITY_TYPES = new Set([
  'customer',
  'contact',
  'account',
  'order',
  'order_line',
  'invoice',
  'payment',
  'action',
]);

function stripCypherComments(cypher: string): string {
  return cypher
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\r\n]*/g, ' ');
}

function validateReadOnlyCypherLexical(rawCypher: string): string {
  const trimmed = rawCypher.trim();
  if (!trimmed) {
    throw new LadybugQueryError(400, 'Cypher query cannot be empty');
  }
  if (trimmed.length > 4000) {
    throw new LadybugQueryError(400, 'Cypher query exceeds maximum length (4,000 characters)');
  }
  const withoutComments = stripCypherComments(trimmed).trim();
  // Strip single optional trailing semicolon, forbid multi-statement queries
  const normalized = withoutComments.replace(/;\s*$/, '').trim();
  if (normalized.includes(';')) {
    throw new LadybugQueryError(400, 'Only a single Cypher statement is permitted per request');
  }
  // Remove quoted string literals before checking write keywords so string values like 'CREATE' are allowed
  const withoutLiterals = normalized
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');

  const match = DISALLOWED_CYPHER_KEYWORDS.exec(withoutLiterals);
  if (match) {
    throw new LadybugQueryError(
      403,
      `Forbidden Cypher clause "${(match[1] ?? '').toUpperCase()}": only read-only MATCH/RETURN queries are permitted`,
    );
  }
  return normalized;
}

function unwrapSingleResult(res: LbugQueryResult | LbugQueryResult[]): LbugQueryResult {
  return Array.isArray(res) ? res[0]! : res;
}

function parsePropertiesJson(raw: unknown): Record<string, unknown> {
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

function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value.toString();
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => toJsonSafe(item));
  if (value instanceof Map) {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of value.entries()) {
      obj[String(k)] = toJsonSafe(v);
    }
    return obj;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      // Omit internal LadybugDB storage offsets (_id, _src, _dst) from user-facing Cypher results
      if (k === '_id' || k === '_src' || k === '_dst') continue;
      if (k === 'properties_json' && typeof v === 'string') {
        out.properties = parsePropertiesJson(v);
        continue;
      }
      out[k] = toJsonSafe(v);
    }
    return out;
  }
  return value;
}

function nodeRecordToTraversalNode(
  raw: Record<string, unknown>,
  hopDistance?: number,
): LadybugTraversalNode {
  const badge = typeof raw.badge === 'string' && raw.badge.length > 0 ? raw.badge : undefined;
  const status = typeof raw.status === 'string' && raw.status.length > 0 ? raw.status : undefined;
  return {
    id: String(raw.id ?? ''),
    type: String(raw.entity_type ?? ''),
    label: String(raw.label ?? raw.id ?? ''),
    subtitle: String(raw.subtitle ?? ''),
    ...(badge ? { badge } : {}),
    ...(status ? { status } : {}),
    traversable: Boolean(raw.traversable),
    ...(hopDistance !== undefined ? { hop_distance: hopDistance } : {}),
    properties: parsePropertiesJson(raw.properties_json),
  };
}

function isNodeVisible(
  raw: Record<string, unknown>,
  allowedTypes: Set<string> | null,
  repCode: string | null,
): boolean {
  const entityType = String(raw.entity_type ?? '');
  if (allowedTypes && !allowedTypes.has(entityType)) {
    return false;
  }
  if (repCode && REP_SCOPED_ENTITY_TYPES.has(entityType)) {
    const nodeRep = typeof raw.rep_code === 'string' ? raw.rep_code : '';
    if (nodeRep && nodeRep !== repCode) {
      return false;
    }
  }
  return true;
}

function computeSnapshotHash(snapshot: GraphSnapshotInput): string {
  const hash = createHash('sha256');
  const sortedNodes = [...snapshot.nodes].sort((a, b) => a.id.localeCompare(b.id));
  const sortedEdges = [...snapshot.edges].sort((a, b) => a.edge_id.localeCompare(b.edge_id));
  hash.update(JSON.stringify({ nodes: sortedNodes, edges: sortedEdges }));
  return hash.digest('hex').slice(0, 24);
}

interface CompanyGraphInstance {
  db: LbugDatabase;
  conn: LbugConnection;
  versionHash: string;
  nodeCount: number;
  edgeCount: number;
  edgeLookup: Map<string, LadybugTraversalEdge>;
  syncedAt: string;
  dbDirPath: string | null;
}

export interface LadybugManagerOptions {
  /** Optional directory for disk-backed per-company LadybugDB databases; defaults to `:memory:`. */
  dataDir?: string;
  /** Per-query execution timeout in milliseconds (default 5000ms). */
  queryTimeoutMs?: number;
}

export class LadybugGraphManager {
  private readonly instances = new Map<string, CompanyGraphInstance>();
  private readonly companyLocks = new Map<string, Promise<unknown>>();
  private readonly dataDir: string | null;
  private readonly queryTimeoutMs: number;

  constructor(options?: LadybugManagerOptions) {
    this.dataDir = options?.dataDir?.trim() ? path.resolve(options.dataDir.trim()) : null;
    this.queryTimeoutMs = options?.queryTimeoutMs ?? 5000;
  }

  private runExclusive<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.companyLocks.get(companyId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.companyLocks.set(
      companyId,
      next.finally(() => {
        if (this.companyLocks.get(companyId) === next) {
          this.companyLocks.delete(companyId);
        }
      }),
    );
    return next;
  }

  async getVersion(): Promise<string> {
    const lbug = await loadLadybug();
    return lbug.Database.getVersion();
  }

  async syncCompanyGraph(
    companyId: string,
    snapshot: GraphSnapshotInput,
  ): Promise<LadybugSyncResponse> {
    return this.runExclusive(companyId, async () => {
      const lbug = await loadLadybug();
      const version = lbug.Database.getVersion();
      const versionHash = computeSnapshotHash(snapshot);

      const existing = this.instances.get(companyId);
      if (existing && existing.versionHash === versionHash) {
        return {
          engine: 'ladybugdb',
          engine_version: version,
          company_id: companyId,
          synced: false,
          cached: true,
          node_count: existing.nodeCount,
          edge_count: existing.edgeCount,
          version_hash: versionHash,
        };
      }

      let dbPath = ':memory:';
      let dbDirPath: string | null = null;
      if (this.dataDir) {
        fs.mkdirSync(this.dataDir, { recursive: true });
        const safeCompany = companyId.replace(/[^a-zA-Z0-9_-]/g, '_');
        dbDirPath = path.join(this.dataDir, `${safeCompany}_${versionHash}`);
        fs.rmSync(dbDirPath, { recursive: true, force: true });
        dbPath = dbDirPath;
      }

      const db = new lbug.Database(dbPath);
      const conn = new lbug.Connection(db, 2);
      conn.setQueryTimeout(this.queryTimeoutMs);

      try {
        await conn.query(
          `CREATE NODE TABLE OntologyNode(
            id STRING,
            entity_type STRING,
            label STRING,
            subtitle STRING,
            badge STRING,
            status STRING,
            rep_code STRING,
            traversable BOOLEAN,
            properties_json STRING,
            PRIMARY KEY (id)
          )`,
        );
        await conn.query(
          `CREATE REL TABLE ONTOLOGY_EDGE(
            FROM OntologyNode TO OntologyNode,
            edge_id STRING,
            link_type STRING,
            kind STRING
          )`,
        );

        const seenNodes = new Set<string>();
        const insertNodeStmt = await conn.prepare(
          `CREATE (:OntologyNode {
            id: $id,
            entity_type: $entity_type,
            label: $label,
            subtitle: $subtitle,
            badge: $badge,
            status: $status,
            rep_code: $rep_code,
            traversable: $traversable,
            properties_json: $properties_json
          })`,
        );

        for (const node of snapshot.nodes) {
          if (!node.id || seenNodes.has(node.id)) continue;
          seenNodes.add(node.id);
          const res = await conn.execute(insertNodeStmt, {
            id: node.id,
            entity_type: node.entity_type,
            label: node.label,
            subtitle: node.subtitle ?? '',
            badge: node.badge ?? '',
            status: node.status ?? '',
            rep_code: node.rep_code ?? '',
            traversable: Boolean(node.traversable),
            properties_json: JSON.stringify(node.properties ?? {}),
          });
          unwrapSingleResult(res).close();
        }

        const edgeLookup = new Map<string, LadybugTraversalEdge>();
        const insertEdgeStmt = await conn.prepare(
          `MATCH (a:OntologyNode {id: $from_id}), (b:OntologyNode {id: $to_id})
           CREATE (a)-[:ONTOLOGY_EDGE {edge_id: $edge_id, link_type: $link_type, kind: $kind}]->(b)`,
        );

        for (const edge of snapshot.edges) {
          if (!edge.edge_id || edgeLookup.has(edge.edge_id)) continue;
          if (!seenNodes.has(edge.from_id) || !seenNodes.has(edge.to_id)) continue;
          const res = await conn.execute(insertEdgeStmt, {
            from_id: edge.from_id,
            to_id: edge.to_id,
            edge_id: edge.edge_id,
            link_type: edge.link_type,
            kind: edge.kind,
          });
          unwrapSingleResult(res).close();
          edgeLookup.set(edge.edge_id, {
            id: edge.edge_id,
            from_id: edge.from_id,
            to_id: edge.to_id,
            link_type: edge.link_type,
            kind: edge.kind,
          });
        }

        const nextInstance: CompanyGraphInstance = {
          db,
          conn,
          versionHash,
          nodeCount: seenNodes.size,
          edgeCount: edgeLookup.size,
          edgeLookup,
          syncedAt: new Date().toISOString(),
          dbDirPath,
        };

        this.instances.set(companyId, nextInstance);

        if (existing) {
          await existing.conn.close().catch(() => undefined);
          await existing.db.close().catch(() => undefined);
          if (existing.dbDirPath) {
            fs.rmSync(existing.dbDirPath, { recursive: true, force: true });
          }
        }

        return {
          engine: 'ladybugdb',
          engine_version: version,
          company_id: companyId,
          synced: true,
          cached: false,
          node_count: nextInstance.nodeCount,
          edge_count: nextInstance.edgeCount,
          version_hash: versionHash,
        };
      } catch (err) {
        await conn.close().catch(() => undefined);
        await db.close().catch(() => undefined);
        if (dbDirPath) {
          fs.rmSync(dbDirPath, { recursive: true, force: true });
        }
        throw err;
      }
    });
  }

  private requireInstance(companyId: string): CompanyGraphInstance {
    const inst = this.instances.get(companyId);
    if (!inst) {
      throw new LadybugQueryError(
        409,
        `Company graph "${companyId}" has not been synced into LadybugDB yet`,
      );
    }
    return inst;
  }

  async traverseMultiHop(
    companyId: string,
    req: LadybugTraverseRequest,
  ): Promise<LadybugTraverseResponse | null> {
    return this.runExclusive(companyId, async () => {
      const lbug = await loadLadybug();
      const version = lbug.Database.getVersion();
      const inst = this.requireInstance(companyId);
      const maxHops = Math.min(Math.max(Math.trunc(req.max_hops ?? 1), 1), 4);
      const maxNodes = Math.min(Math.max(Math.trunc(req.max_nodes ?? 60), 1), 200);
      const allowedTypes = req.allowed_types ? new Set(req.allowed_types) : null;
      const repCode = req.rep_code ?? null;

      // 1. Load root node and verify RBAC / rep_code visibility
      const rootStmt = await inst.conn.prepare(
        `MATCH (n:OntologyNode {id: $id}) RETURN n AS node LIMIT 1`,
      );
      const rootRes = unwrapSingleResult(await inst.conn.execute(rootStmt, { id: req.entity_id }));
      const rootRows = await rootRes.getAll();
      rootRes.close();
      if (rootRows.length === 0) return null;

      const rootRaw = rootRows[0]!.node as Record<string, unknown>;
      if (!isNodeVisible(rootRaw, allowedTypes, repCode)) return null;
      const root = nodeRecordToTraversalNode(rootRaw, 0);

      // 2. Multi-hop shortest-path expansion in LadybugDB openCypher
      const pathStmt = await inst.conn.prepare(
        `MATCH p = (a:OntologyNode {id: $id})-[e:ONTOLOGY_EDGE* SHORTEST 1..${maxHops}]-(b:OntologyNode)
         WHERE a.id <> b.id
         RETURN nodes(p) AS path_nodes, length(p) AS hops`,
      );
      const pathRes = unwrapSingleResult(await inst.conn.execute(pathStmt, { id: req.entity_id }));
      const pathRows = await pathRes.getAll();
      pathRes.close();

      const reachableById = new Map<string, LadybugTraversalNode>();
      for (const row of pathRows) {
        const pathNodes = Array.isArray(row.path_nodes)
          ? (row.path_nodes as Array<Record<string, unknown>>)
          : [];
        if (pathNodes.length < 2) continue;

        // Every intermediate and target node on the path must be visible to the principal
        let allVisible = true;
        for (const pn of pathNodes) {
          if (!isNodeVisible(pn, allowedTypes, repCode)) {
            allVisible = false;
            break;
          }
        }
        if (!allVisible) continue;

        const targetRaw = pathNodes[pathNodes.length - 1]!;
        const targetId = String(targetRaw.id ?? '');
        if (!targetId || targetId === root.id) continue;
        const hopDist = Number(row.hops ?? pathNodes.length - 1);
        const prev = reachableById.get(targetId);
        if (!prev || hopDist < (prev.hop_distance ?? 99)) {
          reachableById.set(targetId, nodeRecordToTraversalNode(targetRaw, hopDist));
        }
      }

      const connectedNodes = Array.from(reachableById.values())
        .sort((a, b) => {
          const hopDiff = (a.hop_distance ?? 99) - (b.hop_distance ?? 99);
          if (hopDiff !== 0) return hopDiff;
          const typeDiff = a.type.localeCompare(b.type);
          if (typeDiff !== 0) return typeDiff;
          return a.label.localeCompare(b.label);
        })
        .slice(0, maxNodes);

      const visibleIdSet = new Set<string>([root.id, ...connectedNodes.map((n) => n.id)]);

      // 3. Query induced edges between all visible nodes in the neighborhood via LadybugDB
      const edgeStmt = await inst.conn.prepare(
        `MATCH (u:OntologyNode)-[r:ONTOLOGY_EDGE]->(v:OntologyNode)
         RETURN u.id AS from_id, v.id AS to_id, r.edge_id AS edge_id, r.link_type AS link_type, r.kind AS kind`,
      );
      const edgeRes = unwrapSingleResult(await inst.conn.execute(edgeStmt, {}));
      const edgeRows = await edgeRes.getAll();
      edgeRes.close();

      const edges: LadybugTraversalEdge[] = [];
      const seenEdgeIds = new Set<string>();
      for (const er of edgeRows) {
        const fromId = String(er.from_id ?? '');
        const toId = String(er.to_id ?? '');
        const edgeId = String(er.edge_id ?? '');
        if (!visibleIdSet.has(fromId) || !visibleIdSet.has(toId) || seenEdgeIds.has(edgeId)) {
          continue;
        }
        seenEdgeIds.add(edgeId);
        edges.push({
          id: edgeId,
          from_id: fromId,
          to_id: toId,
          link_type: String(er.link_type ?? 'RELATED_TO'),
          kind: er.kind === 'custom' ? 'custom' : 'compiled',
        });
      }

      return {
        engine: 'ladybugdb',
        engine_version: version,
        max_hops: maxHops,
        root,
        nodes: connectedNodes,
        edges,
      };
    });
  }

  async findShortestPath(
    companyId: string,
    req: LadybugShortestPathRequest,
  ): Promise<LadybugShortestPathResponse> {
    return this.runExclusive(companyId, async () => {
      const lbug = await loadLadybug();
      const version = lbug.Database.getVersion();
      const inst = this.requireInstance(companyId);
      const maxHops = Math.min(Math.max(Math.trunc(req.max_hops ?? 4), 1), 6);
      const allowedTypes = req.allowed_types ? new Set(req.allowed_types) : null;
      const repCode = req.rep_code ?? null;

      if (req.from_id === req.to_id) {
        const stmt = await inst.conn.prepare(
          `MATCH (n:OntologyNode {id: $id}) RETURN n AS node LIMIT 1`,
        );
        const res = unwrapSingleResult(await inst.conn.execute(stmt, { id: req.from_id }));
        const rows = await res.getAll();
        res.close();
        if (rows.length === 0) {
          return {
            engine: 'ladybugdb',
            engine_version: version,
            found: false,
            hop_count: 0,
            nodes: [],
            edges: [],
          };
        }
        const raw = rows[0]!.node as Record<string, unknown>;
        if (!isNodeVisible(raw, allowedTypes, repCode)) {
          return {
            engine: 'ladybugdb',
            engine_version: version,
            found: false,
            hop_count: 0,
            nodes: [],
            edges: [],
          };
        }
        return {
          engine: 'ladybugdb',
          engine_version: version,
          found: true,
          hop_count: 0,
          nodes: [nodeRecordToTraversalNode(raw, 0)],
          edges: [],
        };
      }

      // First try LadybugDB native SHORTEST path (O(V+E) C++ bidirectional BFS)
      const shortestStmt = await inst.conn.prepare(
        `MATCH p = (a:OntologyNode {id: $from_id})-[e:ONTOLOGY_EDGE* SHORTEST 1..${maxHops}]-(b:OntologyNode {id: $to_id})
         RETURN nodes(p) AS path_nodes, rels(p) AS path_rels, length(p) AS hops
         LIMIT 10`,
      );
      const res = unwrapSingleResult(
        await inst.conn.execute(shortestStmt, { from_id: req.from_id, to_id: req.to_id }),
      );
      const rows = await res.getAll();
      res.close();

      for (const row of rows) {
        const pathNodes = Array.isArray(row.path_nodes)
          ? (row.path_nodes as Array<Record<string, unknown>>)
          : [];
        const pathRels = Array.isArray(row.path_rels)
          ? (row.path_rels as Array<Record<string, unknown>>)
          : [];
        if (pathNodes.length < 2) continue;

        let allVisible = true;
        for (const pn of pathNodes) {
          if (!isNodeVisible(pn, allowedTypes, repCode)) {
            allVisible = false;
            break;
          }
        }
        if (!allVisible) continue;

        const mappedNodes = pathNodes.map((pn, idx) => nodeRecordToTraversalNode(pn, idx));
        const mappedEdges: LadybugTraversalEdge[] = pathRels.map((rel, idx) => {
          const edgeId = String(rel.edge_id ?? `path_edge_${idx}`);
          const known = inst.edgeLookup.get(edgeId);
          if (known) return known;
          return {
            id: edgeId,
            from_id: mappedNodes[idx]?.id ?? '',
            to_id: mappedNodes[idx + 1]?.id ?? '',
            link_type: String(rel.link_type ?? 'RELATED_TO'),
            kind: rel.kind === 'custom' ? 'custom' : 'compiled',
          };
        });

        return {
          engine: 'ladybugdb',
          engine_version: version,
          found: true,
          hop_count: Number(row.hops ?? mappedEdges.length),
          nodes: mappedNodes,
          edges: mappedEdges,
        };
      }

      return {
        engine: 'ladybugdb',
        engine_version: version,
        found: false,
        hop_count: 0,
        nodes: [],
        edges: [],
      };
    });
  }

  async executeReadOnlyCypher(
    companyId: string,
    rawCypher: string,
    limit = 50,
  ): Promise<LadybugCypherResponse> {
    const normalizedCypher = validateReadOnlyCypherLexical(rawCypher);
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);

    return this.runExclusive(companyId, async () => {
      const lbug = await loadLadybug();
      const version = lbug.Database.getVersion();
      const inst = this.requireInstance(companyId);

      const started = Date.now();
      const stmt = await inst.conn.prepare(normalizedCypher);
      if (!stmt.isSuccess()) {
        throw new LadybugQueryError(
          400,
          stmt.getErrorMessage() || 'Cypher syntax or binder error',
        );
      }
      if (!stmt.isReadOnly()) {
        throw new LadybugQueryError(
          403,
          'Forbidden: LadybugDB planner rejected non-read-only Cypher statement',
        );
      }

      const rawRes = await inst.conn.execute(stmt, {});
      const result = unwrapSingleResult(rawRes);
      try {
        const columns = await result.getColumnNames();
        const allRows = await result.getAll();
        const truncated = allRows.length > safeLimit;
        const sliced = allRows.slice(0, safeLimit).map((row) => {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            out[k] = toJsonSafe(v);
          }
          return out;
        });

        return {
          engine: 'ladybugdb',
          engine_version: version,
          columns,
          rows: sliced,
          row_count: sliced.length,
          truncated,
          query_ms: Date.now() - started,
        };
      } finally {
        result.close();
      }
    });
  }

  async closeAll(): Promise<void> {
    for (const [companyId, inst] of this.instances.entries()) {
      await inst.conn.close().catch(() => undefined);
      await inst.db.close().catch(() => undefined);
      if (inst.dbDirPath) {
        fs.rmSync(inst.dbDirPath, { recursive: true, force: true });
      }
      this.instances.delete(companyId);
    }
  }
}

export function createLadybugManagerFromEnv(): LadybugGraphManager {
  return new LadybugGraphManager({
    dataDir: process.env.LADYBUG_DATA_DIR || undefined,
    queryTimeoutMs: Number.parseInt(process.env.LADYBUG_QUERY_TIMEOUT_MS ?? '5000', 10) || 5000,
  });
}
