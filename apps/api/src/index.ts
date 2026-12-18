import { createApp } from './app.js';
import type { Env } from './env.js';
import { dispatchDueScheduledActions } from './services/action-dispatcher.js';

export { EngineContainer } from './container.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      dispatchDueScheduledActions(env).then((summary) => {
        if (summary.checked > 0) {
          console.log('Scheduled action dispatch summary:', JSON.stringify(summary));
        }
      }),
    );
  },
};
