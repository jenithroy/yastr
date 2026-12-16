import { z } from 'zod';
import { IsoDateSchema, MoneySchema, SourceTraceSchema } from './primitives.js';

export const OntologyObjectTypeSchema = z.enum([
  'customer',
  'account',
  'contact',
  'rep',
  'product',
  'supplier',
  'order',
  'order_line',
  'invoice',
  'payment',
]);

export type OntologyObjectType = z.infer<typeof OntologyObjectTypeSchema>;

export const CustomerObjectSchema = z.object({
  id: z.string().min(1), // immutable golden_id
  company_id: z.string().min(1),
  name: z.string().min(1),
  postcode: z.string().min(1),
  terms_days: z.number().int().nonnegative(),
  credit_limit: MoneySchema.optional(),
  max_discount: z.number().min(0).max(100),
  rep_code: z.string().min(1),
  sources: z.array(SourceTraceSchema).default([]),
});

export type CustomerObject = z.infer<typeof CustomerObjectSchema>;

export const AccountObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  customer_id: z.string().min(1), // golden customer_id
  erp_account_no: z.string().min(1),
  source_system: z.string().min(1),
  source: SourceTraceSchema,
});

export type AccountObject = z.infer<typeof AccountObjectSchema>;

export const ContactObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  customer_id: z.string().min(1),
  person: z.string().min(1),
  email: z.string().email(),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  is_primary: z.boolean().default(false),
  source: SourceTraceSchema,
});

export type ContactObject = z.infer<typeof ContactObjectSchema>;

export const RepObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  code: z.string().min(1),
  name: z.string().min(1),
  user_id: z.string().nullable(),
});

export type RepObject = z.infer<typeof RepObjectSchema>;

export const ProductObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  sku: z.string().min(1),
  description: z.string().min(1),
  category: z.string().min(1),
  sell_price: MoneySchema,
  cost: MoneySchema.optional(),
  stock_qty: z.number().finite(),
  supplier_id: z.string().min(1),
  source: SourceTraceSchema,
});

export type ProductObject = z.infer<typeof ProductObjectSchema>;

export const SupplierObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  code: z.string().min(1),
  name: z.string().min(1),
  lead_time_days: z.number().int().nonnegative(),
  source: SourceTraceSchema,
});

export type SupplierObject = z.infer<typeof SupplierObjectSchema>;

export const OrderObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  customer_id: z.string().min(1),
  order_number: z.string().min(1),
  order_date: IsoDateSchema,
  total_amount: MoneySchema,
  source: SourceTraceSchema,
});

export type OrderObject = z.infer<typeof OrderObjectSchema>;

export const OrderLineObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  order_id: z.string().min(1),
  customer_id: z.string().min(1),
  product_id: z.string().min(1),
  sku: z.string().min(1),
  qty: z.number().positive(),
  unit_price: MoneySchema,
  discount_pct: z.number().min(0).max(100),
  cost_at_sale: MoneySchema.optional(),
  line_total: MoneySchema,
  source: SourceTraceSchema,
});

export type OrderLineObject = z.infer<typeof OrderLineObjectSchema>;

export const InvoiceObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  customer_id: z.string().min(1),
  invoice_number: z.string().min(1),
  invoice_date: IsoDateSchema,
  due_date: IsoDateSchema,
  amount: MoneySchema,
  open_balance: MoneySchema,
  source: SourceTraceSchema,
});

export type InvoiceObject = z.infer<typeof InvoiceObjectSchema>;

export const PaymentObjectSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  invoice_id: z.string().min(1),
  customer_id: z.string().min(1),
  payment_date: IsoDateSchema,
  amount: MoneySchema,
  source: SourceTraceSchema,
});

export type PaymentObject = z.infer<typeof PaymentObjectSchema>;
