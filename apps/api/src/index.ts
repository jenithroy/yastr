import { createApp } from './app.js';
import type { Env } from './env.js';
import { syncAllAccountingConnections } from './services/accounting-sync.js';
import { dispatchDueScheduledActions } from './services/action-dispatcher.js';
import { pruneExpiredAuthRecords } from './services/auth-hygiene.js';
import { compileAllCompaniesNativePlaybooks } from './services/native-compiler.js';

export { EngineContainer } from './container.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      Promise.all([
        dispatchDueScheduledActions(env).then((summary) => {
          if (summary.checked > 0) {
            console.log('Scheduled action dispatch summary:', JSON.stringify(summary));
          }
        }),
        pruneExpiredAuthRecords(env.DB).then((summary) => {
          if (
            summary.sessions_deleted > 0 ||
            summary.reset_tokens_deleted > 0 ||
            summary.rate_limits_deleted > 0
          ) {
            console.log('Scheduled auth hygiene summary:', JSON.stringify(summary));
          }
        }),
        // Sequenced: compile only after accounting sync settles, so playbooks never read a
        // half-synced ledger. Each sync runs its own DQ gates; compile honours the freeze.
        syncAllAccountingConnections(env)
          .then((summary) => {
            if (summary.connections_checked > 0) {
              console.log('Scheduled accounting sync summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled accounting sync failed:', err);
          })
          .then(() => compileAllCompaniesNativePlaybooks(env.DB))
          .then((summary) => {
            if (
              summary.overdue_actions_upserted > 0 ||
              summary.dormant_actions_upserted > 0 ||
              summary.resolved_actions > 0 ||
              summary.companies_frozen.length > 0
            ) {
              console.log('Scheduled native compile summary:', JSON.stringify(summary));
            }
          }),
      ]),
    );
  },
};
