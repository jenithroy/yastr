import { Hono } from 'hono';
import type { AppContextEnv } from './env.js';
import { actionRoutes } from './routes/actions.js';
import { authRoutes } from './routes/auth.js';
import { crmRoutes } from './routes/crm.js';
import { objectRoutes } from './routes/objects.js';
import { ontologyRoutes } from './routes/ontology.js';
import { opsRoutes } from './routes/ops.js';
import { teamRoutes } from './routes/team.js';
import { waitlistRoutes } from './routes/waitlist.js';

export function createApp() {
  const app = new Hono<AppContextEnv>();

  const v1 = new Hono<AppContextEnv>();
  v1.route('/', authRoutes);
  v1.route('/', crmRoutes);
  v1.route('/', ontologyRoutes);
  v1.route('/', objectRoutes);
  v1.route('/', actionRoutes);
  v1.route('/', opsRoutes);
  v1.route('/', teamRoutes);
  v1.route('/', waitlistRoutes);

  app.route('/api/v1', v1);

  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  app.onError((err, c) => {
    console.error('Unhandled API error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  });

  return app;
}
