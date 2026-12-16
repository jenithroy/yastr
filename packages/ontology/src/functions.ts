import { z } from 'zod';
import { MoneySchema } from './primitives.js';

export const CustomerDerivedFunctionsSchema = z.object({
  revenue_12m: MoneySchema,
  gross_margin_12m: MoneySchema.optional(),
  days_late_avg: z.number().finite().nonnegative(),
  order_gap_median: z.number().finite().nonnegative().nullable(),
  days_since_last_order: z.number().int().nonnegative().nullable(),
  credit_used: MoneySchema.optional(),
});

export type CustomerDerivedFunctions = z.infer<typeof CustomerDerivedFunctionsSchema>;

export const ProductDerivedFunctionsSchema = z.object({
  units_per_day_90d: z.number().finite().nonnegative(),
  days_cover: z.number().finite().nonnegative().nullable(),
  stock_value: MoneySchema.optional(),
});

export type ProductDerivedFunctions = z.infer<typeof ProductDerivedFunctionsSchema>;

export const ALL_DERIVED_FUNCTIONS = [
  { name: 'revenue_12m', object: 'customer', description: 'Trailing 12-month net order revenue (GBP)', sensitive: false },
  { name: 'gross_margin_12m', object: 'customer', description: 'Trailing 12-month gross margin (GBP)', sensitive: true },
  { name: 'days_late_avg', object: 'customer', description: 'Average days past due date across recent invoices', sensitive: false },
  { name: 'order_gap_median', object: 'customer', description: 'Median days between consecutive customer orders', sensitive: false },
  { name: 'days_since_last_order', object: 'customer', description: 'Days elapsed since the most recent order', sensitive: false },
  { name: 'credit_used', object: 'customer', description: 'Total open unpaid invoice balance (GBP)', sensitive: true },
  { name: 'units_per_day_90d', object: 'product', description: 'Average units sold per day over trailing 90 days', sensitive: false },
  { name: 'days_cover', object: 'product', description: 'Estimated days of stock remaining at 90-day run rate', sensitive: false },
  { name: 'stock_value', object: 'product', description: 'On-hand stock quantity multiplied by unit cost (GBP)', sensitive: true },
] as const;
