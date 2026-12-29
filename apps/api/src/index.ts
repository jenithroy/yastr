import { createApp } from './app.js';
import type { Env } from './env.js';
import { syncAllAccountingConnections } from './services/accounting-sync.js';
import { dispatchDueScheduledActions, MAX_SCHEDULED_RETRIES } from './services/action-dispatcher.js';
import { pruneExpiredAuthRecords } from './services/auth-hygiene.js';
import { deliverPendingAlertEmails, reconcileActionAlerts } from './services/alerts.js';
import { runBoundedAutopilotAllCompanies } from './services/autonomy-engine.js';
import { snapshotAllCompanies } from './services/customer-history.js';
import { compileAllCompaniesWithLedgerGates } from './services/gated-compile.js';
import { runDeclarativeTriggersAllCompanies } from './services/ontology-triggers.js';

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
            summary.rate_limits_deleted > 0 ||
            summary.read_audit_events_deleted > 0
          ) {
            console.log('Scheduled auth hygiene summary:', JSON.stringify(summary));
          }
        }),
        // Sequenced: compile only after accounting sync settles, so playbooks never read a
        // half-synced ledger. Gates re-run when the ledger changed; compile honours the freeze.
        // Customer metric snapshots follow the compile (same settled ledger). Alert emails go out
        // last so they include anything raised in this tick.
        syncAllAccountingConnections(env)
          .then((summary) => {
            if (summary.connections_checked > 0) {
              console.log('Scheduled accounting sync summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled accounting sync failed:', err);
          })
          .then(() => compileAllCompaniesWithLedgerGates(env.DB))
          .then((summary) => {
            if (
              summary.gates_run > 0 ||
              summary.overdue_actions_upserted > 0 ||
              summary.dormant_actions_upserted > 0 ||
              summary.resolved_actions > 0 ||
              summary.companies_frozen.length > 0
            ) {
              console.log('Scheduled native compile summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled native compile failed:', err);
          })
          .then(() => runBoundedAutopilotAllCompanies(env))
          .then((summary) => {
            if (summary.companies_checked > 0 && (summary.total_executed > 0 || summary.total_escalated > 0)) {
              console.log('Scheduled bounded auto-pilot summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled bounded auto-pilot failed:', err);
          })
          .then(() => runDeclarativeTriggersAllCompanies(env))
          .then((summary) => {
            if (summary.triggers_checked > 0 || summary.companies_frozen.length > 0) {
              console.log('Scheduled declarative triggers summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled declarative triggers failed:', err);
          })
          .then(() => snapshotAllCompanies(env.DB))
          .then((summary) => {
            if (summary.companies_snapshotted > 0 || summary.pruned_rows > 0) {
              console.log('Scheduled customer history summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled customer history snapshot failed:', err);
          })
          .then(() => reconcileActionAlerts(env.DB, MAX_SCHEDULED_RETRIES))
          .then(() => deliverPendingAlertEmails(env))
          .then((summary) => {
            if (summary.checked > 0) {
              console.log('Scheduled alert email summary:', JSON.stringify(summary));
            }
          })
          .catch((err) => {
            console.error('Scheduled alert delivery failed:', err);
          }),
      ]),
    );
  },
};
