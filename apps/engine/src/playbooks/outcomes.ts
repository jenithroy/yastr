import { createHash } from 'node:crypto';
import type { DuckDBConnection } from '@duckdb/node-api';
import { gbpToPence } from '@yastr/ontology';
import { queryAll } from '../duckdb.js';
import type { DetectedOutcome, TrackableAction } from '../types.js';

function deterministicOutcomeId(actionId: string, outcomeKey: string): string {
  const hash = createHash('sha256')
    .update(`${actionId}|${outcomeKey}`)
    .digest('hex')
    .slice(0, 20);
  return `out_${hash}`;
}

export async function trackActionOutcomes(
  conn: DuckDBConnection,
  runId: string,
  trackableActions: TrackableAction[],
  nowIso = new Date().toISOString(),
): Promise<{ outcomes: DetectedOutcome[]; resolvedActionIds: string[] }> {
  const outcomes: DetectedOutcome[] = [];
  const resolvedActionIds: string[] = [];

  for (const action of trackableActions) {
    const alreadyRecorded = new Set(action.already_recorded_keys);
    const approvedDate = action.approved_at.slice(0, 10);
    const escCustomerId = action.subject_id.replace(/'/g, "''");

    if (action.playbook === 'overdue_invoices') {
      // Check every cited invoice's current open_balance vs original evidence open_balance
      const citedInvoices: Array<{
        invoiceId: string;
        invoiceNumber: string;
        originalOpenPence: number;
      }> = [];

      for (const ev of action.evidence) {
        const invId = typeof ev.fields.invoice_id === 'string' ? ev.fields.invoice_id : null;
        const invNum = typeof ev.fields.invoice_number === 'string' ? ev.fields.invoice_number : ev.source_id;
        const openObj = ev.fields.open_balance;
        const origAmount =
          openObj && typeof openObj === 'object' && 'amount' in openObj && typeof openObj.amount === 'number'
            ? openObj.amount
            : 0;
        if (invId && origAmount > 0) {
          citedInvoices.push({
            invoiceId: invId,
            invoiceNumber: invNum,
            originalOpenPence: gbpToPence(origAmount),
          });
        }
      }

      if (citedInvoices.length === 0) continue;

      const currentRows = await queryAll<{
        id: string;
        invoice_number: string;
        open_balance: number;
      }>(
        conn,
        `
        SELECT id, invoice_number, open_balance
        FROM ont_invoices
        WHERE customer_id = '${escCustomerId}'
        `,
      );
      const currentById = new Map(currentRows.map((r) => [r.id, r]));

      let allSettled = true;
      let totalPaidDeltaPence = 0;
      const settledDetails: Array<{ invoice_number: string; paid_gbp: number; remaining_gbp: number }> = [];

      for (const cited of citedInvoices) {
        const cur = currentById.get(cited.invoiceId);
        const currentOpenPence = cur ? gbpToPence(cur.open_balance) : 0;
        if (currentOpenPence > 0) {
          allSettled = false;
        }
        const paidPence = Math.max(0, cited.originalOpenPence - currentOpenPence);
        if (paidPence > 0) {
          totalPaidDeltaPence += paidPence;
          settledDetails.push({
            invoice_number: cited.invoiceNumber,
            paid_gbp: paidPence / 100,
            remaining_gbp: currentOpenPence / 100,
          });
        }
      }

      const netNewRecoveryPence = Math.max(0, totalPaidDeltaPence - action.already_recovered_pence);
      const outcomeKey = `invoice_paid:${runId}:${totalPaidDeltaPence}`;

      if (netNewRecoveryPence > 0 && !alreadyRecorded.has(outcomeKey)) {
        outcomes.push({
          id: deterministicOutcomeId(action.id, outcomeKey),
          action_id: action.id,
          outcome_type: 'invoice_paid',
          recovered_pence: netNewRecoveryPence,
          evidence: {
            outcome_key: outcomeKey,
            invoices: settledDetails,
            all_settled: allSettled,
          },
          detected_run_id: runId,
          detected_at: nowIso,
          resolves_action: allSettled,
        });
      }

      if (allSettled && totalPaidDeltaPence > 0) {
        resolvedActionIds.push(action.id);
      }
    } else if (action.playbook === 'dormant_accounts') {
      const newOrders = await queryAll<{
        id: string;
        order_number: string;
        order_date: string;
        total_amount: number;
      }>(
        conn,
        `
        SELECT id, order_number, order_date, total_amount
        FROM ont_orders
        WHERE customer_id = '${escCustomerId}'
          AND CAST(order_date AS DATE) >= DATE '${approvedDate}'
        ORDER BY CAST(order_date AS DATE) ASC
        `,
      );

      let anyReordered = false;
      for (const ord of newOrders) {
        const outcomeKey = `reorder:${ord.id}`;
        if (alreadyRecorded.has(outcomeKey)) {
          anyReordered = true;
          continue;
        }
        const recoveredPence = gbpToPence(ord.total_amount);
        if (recoveredPence > 0) {
          anyReordered = true;
          outcomes.push({
            id: deterministicOutcomeId(action.id, outcomeKey),
            action_id: action.id,
            outcome_type: 'customer_reordered',
            recovered_pence: recoveredPence,
            evidence: {
              outcome_key: outcomeKey,
              order_id: ord.id,
              order_number: ord.order_number,
              order_date: ord.order_date,
              order_total_gbp: ord.total_amount,
            },
            detected_run_id: runId,
            detected_at: nowIso,
            resolves_action: true,
          });
        }
      }

      if (anyReordered) {
        resolvedActionIds.push(action.id);
      }
    }
  }

  return {
    outcomes,
    resolvedActionIds: Array.from(new Set(resolvedActionIds)),
  };
}
