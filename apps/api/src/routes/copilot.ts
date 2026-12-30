import { Hono } from 'hono';
import { z } from 'zod';
import { canAuthorOntology } from '@yastr/ontology';
import type { AppContextEnv } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import {
  CopilotChatInputSchema,
  getCopilotStatus,
  runGovernedCopilotChat,
  searchCopilotMemories,
  triggerCopilotDreamCycle,
} from '../services/copilot.js';

const MemorySearchBodySchema = z.object({
  query: z.string().trim().min(1).max(1000),
  top_k: z.number().int().min(1).max(20).optional().default(8),
});

const DreamBodySchema = z.object({
  dry_run: z.boolean().optional().default(false),
  limit: z.number().int().min(1).max(100).optional().default(20),
  top_k: z.number().int().min(1).max(20).optional().default(10),
});

export const copilotRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/copilot/status
 * Reports live Local AI PC connectivity, installed Ollama models, LadybugDB memory stats,
 * and caller capabilities without exposing raw tokens.
 */
copilotRoutes.get('/copilot/status', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role === 'admin') {
    return c.json({ error: 'Forbidden: admin role does not have commercial ontology copilot access' }, 403);
  }
  const status = await getCopilotStatus(c.env, principal);
  return sendGovernedJson(c, status);
});

/**
 * POST /api/v1/copilot/chat
 * RBAC-grounded operational Q&A backed by your PC's local Ollama + dreamed LadybugDB memories.
 * Strictly read-only & advisory; hidden fields are stripped before prompt construction.
 */
copilotRoutes.post('/copilot/chat', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role === 'admin') {
    return c.json({ error: 'Forbidden: admin role does not have commercial ontology copilot access' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CopilotChatInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid copilot chat payload', details: parsed.error.flatten() }, 400);
  }

  const res = await runGovernedCopilotChat(c.env, principal, parsed.data);
  if (!res.ok) {
    return c.json({ error: res.error }, res.status as 400 | 403 | 502 | 503);
  }
  return sendGovernedJson(c, res.data);
});

/**
 * POST /api/v1/copilot/memory/search
 * Queries the local PC's LadybugDB dreamed memory graph directly from /app.
 */
copilotRoutes.post('/copilot/memory/search', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role === 'admin') {
    return c.json({ error: 'Forbidden: admin role cannot query operational memories' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = MemorySearchBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid memory search payload', details: parsed.error.flatten() }, 400);
  }

  const res = await searchCopilotMemories(c.env, parsed.data.query, parsed.data.top_k);
  if (!res.ok) {
    return c.json({ error: res.error }, 503);
  }
  return sendGovernedJson(c, {
    query: parsed.data.query,
    used_embeddings: res.used_embeddings,
    items: res.items,
  });
});

/**
 * POST /api/v1/copilot/dream
 * Owner-only: triggers a dry-run preview or live 5-op dreaming cycle on the local PC's
 * LadybugDB + Ollama memory server.
 */
copilotRoutes.post('/copilot/dream', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: running memory dreaming requires owner role' }, 403);
  }
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as unknown;
  const parsed = DreamBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid dream payload', details: parsed.error.flatten() }, 400);
  }

  const res = await triggerCopilotDreamCycle(c.env, principal, parsed.data);
  if (!res.ok) {
    return c.json({ error: res.error }, res.status as 403 | 503);
  }
  return sendGovernedJson(c, res.data);
});
