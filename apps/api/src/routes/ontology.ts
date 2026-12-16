import { Hono } from 'hono';
import { getOntologyMetadataForRole } from '@yastr/ontology';
import type { AppContextEnv } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';

export const ontologyRoutes = new Hono<AppContextEnv>();

ontologyRoutes.get('/ontology', requireAuth, (c) => {
  const principal = getPrincipal(c);
  return sendGovernedJson(c, getOntologyMetadataForRole(principal.role));
});
