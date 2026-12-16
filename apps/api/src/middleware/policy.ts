import type { Context } from 'hono';
import { apiEnvelope, stripHiddenFields, type Principal } from '@yastr/ontology';
import type { AppContextEnv } from '../env.js';

export function getPrincipal(c: Context<AppContextEnv>): Principal {
  const principal = c.get('principal');
  if (!principal) {
    throw new Error('Principal missing from authenticated context');
  }
  return principal;
}

/**
 * Single governed JSON serializer: strips hidden fields server-side based on role
 * and wraps every response in the versioned { as_of, run_id, data } envelope.
 */
export function sendGovernedJson<T>(
  c: Context<AppContextEnv>,
  data: T,
  status: 200 | 201 = 200,
): Response {
  const principal = getPrincipal(c);
  const sanitized = stripHiddenFields(principal.role, data);
  const runId = c.get('latestRunId') ?? null;
  return c.json(apiEnvelope(sanitized, runId), status);
}
