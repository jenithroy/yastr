import { z } from 'zod';

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD');

export const IsoDateTimeSchema = z.string().datetime({ offset: true });

export const MoneySchema = z.object({
  amount: z.number().finite(),
  currency: z.literal('GBP'),
});

export type Money = z.infer<typeof MoneySchema>;

export function gbp(amount: number): Money {
  return {
    amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    currency: 'GBP',
  };
}

export function penceToGbp(pence: number): Money {
  return gbp(pence / 100);
}

export function gbpToPence(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100);
}

export const SourceTraceSchema = z.object({
  source_system: z.string().min(1),
  source_id: z.string().min(1),
  synced_at: IsoDateTimeSchema,
});

export type SourceTrace = z.infer<typeof SourceTraceSchema>;

export function createApiEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    as_of: IsoDateTimeSchema,
    run_id: z.string().nullable(),
    data: dataSchema,
  });
}

export interface ApiEnvelope<T> {
  as_of: string;
  run_id: string | null;
  data: T;
}

export function apiEnvelope<T>(data: T, runId: string | null, asOf = new Date().toISOString()): ApiEnvelope<T> {
  return {
    as_of: asOf,
    run_id: runId,
    data,
  };
}
