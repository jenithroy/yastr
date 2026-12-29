import { Hono } from 'hono';
import { z } from 'zod';
import { canAuthorOntology, stripHiddenFields } from '@yastr/ontology';
import type { AppContextEnv } from '../env.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireSessionOrApiKey } from '../middleware/auth.js';
import { getPrincipal } from '../middleware/policy.js';
import { hasLiveEngine } from '../services/engine-client.js';
import {
  createOntologyGraphStore,
  GraphStoreError,
  type TraversableEntityType,
} from '../services/ontology-graph.js';
import {
  buildOntologyManifest,
  executeGovernedOntologyAction,
  ExecuteOntologyActionSchema,
  OntologyQueryInputSchema,
  runGovernedOntologyQuery,
} from '../services/ontology-query.js';
import { listOntologyTriggers, runOntologyTrigger } from '../services/ontology-triggers.js';

const MCP_PROTOCOL_VERSION = '2025-03-26';

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.unknown()).optional(),
});

const TraverseArgsSchema = z.object({
  entity_type: z.enum(['customer', 'product', 'supplier']),
  entity_id: z.string().trim().min(1).max(80),
  hops: z.number().int().min(1).max(4).optional().default(1),
});

const ShortestPathArgsSchema = z.object({
  from_id: z.string().trim().min(1).max(120),
  to_id: z.string().trim().min(1).max(120),
  max_hops: z.number().int().min(1).max(6).optional().default(4),
});

const CypherArgsSchema = z.object({
  cypher: z.string().trim().min(1).max(4000),
  limit: z.number().int().min(1).max(200).optional().default(50),
});

interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function jsonRpcResult(id: string | number | null | undefined, result: unknown) {
  return {
    jsonrpc: '2.0' as const,
    id: id ?? null,
    result,
  };
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
) {
  return {
    jsonrpc: '2.0' as const,
    id: id ?? null,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function toolOk(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: false,
  };
}

function toolError(message: string, status?: number) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: message, ...(status ? { status } : {}) }),
      },
    ],
    isError: true,
  };
}

export const mcpRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/mcp
 * Lightweight capability/discovery endpoint for operators & MCP clients checking reachability.
 */
mcpRoutes.get('/mcp', requireSessionOrApiKey('ontology:read'), (c) => {
  const principal = getPrincipal(c);
  const scopes = c.get('apiKeyScopes') ?? ['ontology:read', 'ontology:execute'];
  return c.json({
    server: 'yastr-ontology-mcp',
    protocol_version: MCP_PROTOCOL_VERSION,
    transport: 'streamable-http',
    endpoint: '/api/v1/mcp',
    role: principal.role,
    can_execute_actions: scopes.includes('ontology:execute'),
  });
});

/**
 * POST /api/v1/mcp
 * Standards-compliant Model Context Protocol (MCP) JSON-RPC 2.0 Streamable HTTP endpoint.
 * Authenticated via `Authorization: Bearer yst_...` (or workspace session cookie).
 * Enforces RBAC role inheritance, API key scopes, anti-inference guards, DQ freeze, and audit trails.
 */
mcpRoutes.post('/mcp', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const apiKeyId = c.get('apiKeyId');
  const apiKeyName = c.get('apiKeyName');
  const apiKeyScopes = c.get('apiKeyScopes');
  // Session-authenticated users inherit their role's capabilities; Bearer keys are explicitly scope-gated
  const canExecuteScope = !apiKeyId || Boolean(apiKeyScopes?.includes('ontology:execute'));

  const rawBody = await c.req.json().catch(() => null);
  const parsed = JsonRpcRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      jsonRpcError(null, -32600, 'Invalid JSON-RPC 2.0 request', parsed.error.flatten()),
      400,
    );
  }

  const { id, method, params } = parsed.data;
  const actorMeta = apiKeyId ? { apiKeyId, apiKeyName } : undefined;

  // 1. Lifecycle & keepalive
  if (method === 'initialize') {
    return c.json(
      jsonRpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: {
          name: 'yastr-ontology-mcp',
          version: c.env.APP_VERSION ?? '0.1.0',
        },
        instructions:
          'Governed company ontology & action layer. Call ontology_manifest first to discover custom company properties and callable actions. All queries and executions enforce RBAC, DQ circuit breakers, and append-only audit trails.',
      }),
    );
  }

  if (method === 'notifications/initialized') {
    return c.body(null, 202);
  }

  if (method === 'ping') {
    return c.json(jsonRpcResult(id, {}));
  }

  // 2. MCP Resources (read-only schema & manifest documents)
  if (method === 'resources/list') {
    return c.json(
      jsonRpcResult(id, {
        resources: [
          {
            uri: 'yastr://ontology/manifest',
            name: 'Company Ontology & Action Manifest',
            description:
              'Live role-scoped object types, custom company properties, relations, and callable action schemas.',
            mimeType: 'application/json',
          },
          {
            uri: 'yastr://ontology/schema',
            name: 'Compiled Ontology Schema Graph',
            description:
              'Live property-graph object counts, derived functions, RBAC field visibility, and directional edges.',
            mimeType: 'application/json',
          },
        ],
      }),
    );
  }

  if (method === 'resources/read') {
    const uri = typeof params?.uri === 'string' ? params.uri : '';
    if (uri === 'yastr://ontology/manifest') {
      const manifest = await buildOntologyManifest(c.env, principal);
      return c.json(
        jsonRpcResult(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(manifest, null, 2),
            },
          ],
        }),
      );
    }
    if (uri === 'yastr://ontology/schema') {
      const store = createOntologyGraphStore(c.env);
      const graph = await store.getSchemaGraph(principal);
      return c.json(
        jsonRpcResult(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(graph, null, 2),
            },
          ],
        }),
      );
    }
    return c.json(jsonRpcError(id, -32602, `Unknown resource URI: ${uri}`));
  }

  // 3. MCP Tools Discovery (dynamically filtered by caller's API key scopes)
  if (method === 'tools/list') {
    const tools: McpToolDescriptor[] = [
      {
        name: 'ontology_manifest',
        description:
          'Returns the live, role-scoped company ontology schema, custom properties (custom.<key>), relations, and executable action definitions.',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
      {
        name: 'ontology_query',
        description:
          'Runs a structured, RBAC-governed query over compiled ontology objects (customer, product, supplier, invoice, action), supporting filters on built-in and custom.<key> properties plus optional 1-hop graph links.',
        inputSchema: {
          type: 'object',
          required: ['object_type'],
          properties: {
            object_type: {
              type: 'string',
              enum: ['customer', 'product', 'supplier', 'invoice', 'action'],
            },
            filters: {
              type: 'array',
              items: {
                type: 'object',
                required: ['field', 'op', 'value'],
                properties: {
                  field: { type: 'string', description: 'Built-in field or custom.<key>' },
                  op: {
                    type: 'string',
                    enum: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in'],
                  },
                  value: {
                    description: 'Scalar or array value to compare against',
                  },
                },
              },
            },
            include_links: { type: 'boolean', default: false },
            include_custom_properties: { type: 'boolean', default: true },
            order_by: {
              type: 'object',
              properties: {
                field: { type: 'string' },
                direction: { type: 'string', enum: ['asc', 'desc'] },
              },
            },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
          },
        },
      },
      {
        name: 'ontology_traverse',
        description:
          'Traverses compiled relationships and explicit custom property-graph links up to 1..4 hops around a specific customer, product, or supplier (powered by LadybugDB when attached, D1 BFS fallback otherwise).',
        inputSchema: {
          type: 'object',
          required: ['entity_type', 'entity_id'],
          properties: {
            entity_type: { type: 'string', enum: ['customer', 'product', 'supplier'] },
            entity_id: { type: 'string', description: 'Golden entity ID' },
            hops: { type: 'integer', minimum: 1, maximum: 4, default: 1 },
          },
        },
      },
      {
        name: 'ontology_shortest_path',
        description:
          'Finds the shortest relationship path between two ontology entities (e.g., supplier to action, or customer to customer across custom links).',
        inputSchema: {
          type: 'object',
          required: ['from_id', 'to_id'],
          properties: {
            from_id: { type: 'string', description: 'Source entity ID' },
            to_id: { type: 'string', description: 'Target entity ID' },
            max_hops: { type: 'integer', minimum: 1, maximum: 6, default: 4 },
          },
        },
      },
    ];

    if (canAuthorOntology(principal.role) && hasLiveEngine(c.env)) {
      tools.push({
        name: 'ontology_cypher',
        description:
          'Executes a strictly read-only openCypher query over the company OntologyNode / ONTOLOGY_EDGE graph in embedded LadybugDB (owner-only).',
        inputSchema: {
          type: 'object',
          required: ['cypher'],
          properties: {
            cypher: { type: 'string', description: 'Read-only openCypher MATCH...RETURN query' },
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
          },
        },
      });
    }

    if (canExecuteScope) {
      tools.push({
        name: 'ontology_execute_action',
        description:
          'Executes a deterministic, policy-gated action (approve_action, dismiss_action, set_dispute_pause, set_custom_property, create_task). Pass dry_run=true to validate eligibility without mutating.',
        inputSchema: {
          type: 'object',
          required: ['action_type'],
          properties: {
            action_type: {
              type: 'string',
              enum: [
                'approve_action',
                'dismiss_action',
                'set_dispute_pause',
                'set_custom_property',
                'create_task',
              ],
            },
            action_id: { type: 'string' },
            customer_id: { type: 'string' },
            object_type: { type: 'string', enum: ['customer', 'product', 'supplier'] },
            object_id: { type: 'string' },
            key: { type: 'string' },
            value: {},
            dispute_paused: { type: 'boolean' },
            reason: { type: 'string' },
            note: { type: 'string' },
            title: { type: 'string' },
            due_date: { type: 'string', description: 'ISO date YYYY-MM-DD' },
            dry_run: { type: 'boolean', default: false },
          },
        },
      });
      if (canAuthorOntology(principal.role)) {
        tools.push({
          name: 'ontology_run_trigger',
          description:
            'Evaluates and idempotently executes (or dry_run previews) a company-defined declarative trigger rule.',
          inputSchema: {
            type: 'object',
            required: ['trigger_id'],
            properties: {
              trigger_id: { type: 'string' },
              dry_run: { type: 'boolean', default: true },
            },
          },
        });
      }
    }

    if (canAuthorOntology(principal.role)) {
      tools.push({
        name: 'ontology_list_triggers',
        description: 'Lists all company-defined declarative ontology triggers and their run counts.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      });
    }

    return c.json(jsonRpcResult(id, { tools }));
  }

  // 4. MCP Tool Invocation
  if (method === 'tools/call') {
    const toolName = typeof params?.name === 'string' ? params.name : '';
    const args =
      params?.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};

    await writeAuditEvent(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'mcp_tool_call',
      resourceType: 'mcp_tool',
      resourceId: toolName || 'unknown',
      metadata: {
        tool: toolName,
        ...(actorMeta ? { api_key_id: actorMeta.apiKeyId, api_key_name: actorMeta.apiKeyName } : {}),
      },
    });

    if (toolName === 'ontology_manifest') {
      const manifest = await buildOntologyManifest(c.env, principal);
      return c.json(jsonRpcResult(id, toolOk(manifest)));
    }

    if (toolName === 'ontology_query') {
      const parsedArgs = OntologyQueryInputSchema.safeParse(args);
      if (!parsedArgs.success) {
        return c.json(
          jsonRpcResult(id, toolError(`Invalid ontology_query arguments: ${parsedArgs.error.message}`, 400)),
        );
      }
      const res = await runGovernedOntologyQuery(c.env.DB, principal, parsedArgs.data, actorMeta);
      if (!res.ok) {
        return c.json(jsonRpcResult(id, toolError(res.error, res.status)));
      }
      return c.json(jsonRpcResult(id, toolOk(res.data)));
    }

    if (toolName === 'ontology_traverse') {
      const parsedArgs = TraverseArgsSchema.safeParse(args);
      if (!parsedArgs.success) {
        return c.json(
          jsonRpcResult(id, toolError('Invalid ontology_traverse arguments; expected entity_type and entity_id', 400)),
        );
      }
      const store = createOntologyGraphStore(c.env);
      const traversal = await store.traverseEntity(
        principal,
        parsedArgs.data.entity_type as TraversableEntityType,
        parsedArgs.data.entity_id,
        parsedArgs.data.hops,
      );
      if (!traversal) {
        return c.json(
          jsonRpcResult(id, toolError('Entity not found or forbidden for your role', 404)),
        );
      }
      return c.json(jsonRpcResult(id, toolOk(stripHiddenFields(principal.role, traversal))));
    }

    if (toolName === 'ontology_shortest_path') {
      const parsedArgs = ShortestPathArgsSchema.safeParse(args);
      if (!parsedArgs.success) {
        return c.json(
          jsonRpcResult(id, toolError('Invalid ontology_shortest_path arguments; expected from_id and to_id', 400)),
        );
      }
      const store = createOntologyGraphStore(c.env);
      const pathRes = await store.findShortestPath(principal, parsedArgs.data);
      return c.json(jsonRpcResult(id, toolOk(stripHiddenFields(principal.role, pathRes))));
    }

    if (toolName === 'ontology_cypher') {
      if (!canAuthorOntology(principal.role)) {
        return c.json(jsonRpcResult(id, toolError('Forbidden: requires owner role', 403)));
      }
      const parsedArgs = CypherArgsSchema.safeParse(args);
      if (!parsedArgs.success) {
        return c.json(
          jsonRpcResult(id, toolError('Invalid ontology_cypher arguments; expected cypher string', 400)),
        );
      }
      const store = createOntologyGraphStore(c.env);
      try {
        const cypherRes = await store.runCypherQuery(
          principal,
          parsedArgs.data.cypher,
          parsedArgs.data.limit,
        );
        return c.json(jsonRpcResult(id, toolOk(cypherRes)));
      } catch (err) {
        if (err instanceof GraphStoreError) {
          return c.json(jsonRpcResult(id, toolError(err.message, err.status)));
        }
        throw err;
      }
    }

    if (toolName === 'ontology_execute_action') {
      if (!canExecuteScope) {
        return c.json(
          jsonRpcResult(
            id,
            toolError('Forbidden: API key lacks required scope "ontology:execute"', 403),
          ),
        );
      }
      const parsedArgs = ExecuteOntologyActionSchema.safeParse(args);
      if (!parsedArgs.success) {
        return c.json(
          jsonRpcResult(
            id,
            toolError(`Invalid ontology_execute_action arguments: ${parsedArgs.error.message}`, 400),
          ),
        );
      }
      const res = await executeGovernedOntologyAction(c.env, principal, parsedArgs.data, actorMeta);
      if (!res.ok) {
        return c.json(jsonRpcResult(id, toolError(res.error, res.status)));
      }
      return c.json(jsonRpcResult(id, toolOk(res.data)));
    }

    if (toolName === 'ontology_list_triggers') {
      if (!canAuthorOntology(principal.role)) {
        return c.json(jsonRpcResult(id, toolError('Forbidden: requires owner role', 403)));
      }
      const items = await listOntologyTriggers(c.env.DB, principal.company_id);
      return c.json(jsonRpcResult(id, toolOk({ items })));
    }

    if (toolName === 'ontology_run_trigger') {
      if (!canExecuteScope) {
        return c.json(
          jsonRpcResult(
            id,
            toolError('Forbidden: API key lacks required scope "ontology:execute"', 403),
          ),
        );
      }
      if (!canAuthorOntology(principal.role)) {
        return c.json(jsonRpcResult(id, toolError('Forbidden: requires owner role', 403)));
      }
      const triggerId = typeof args.trigger_id === 'string' ? args.trigger_id.trim() : '';
      if (!triggerId) {
        return c.json(jsonRpcResult(id, toolError('Missing required argument: trigger_id', 400)));
      }
      const res = await runOntologyTrigger(c.env, principal, triggerId, {
        dry_run: args.dry_run === true,
        apiKeyId: actorMeta?.apiKeyId,
        apiKeyName: actorMeta?.apiKeyName,
      });
      if (!res.ok) {
        return c.json(jsonRpcResult(id, toolError(res.error, res.status)));
      }
      return c.json(jsonRpcResult(id, toolOk(res.data)));
    }

    return c.json(jsonRpcError(id, -32601, `Unknown MCP tool: ${toolName}`));
  }

  return c.json(jsonRpcError(id, -32601, `Method not found: ${method}`));
});
