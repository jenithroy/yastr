import { z } from 'zod';
import type { PlaybookName } from './actions.js';
import { ALL_DERIVED_FUNCTIONS } from './functions.js';
import type { OntologyObjectType } from './objects.js';

export const RoleSchema = z.enum(['owner', 'credit_control', 'sales_rep', 'admin']);
export type Role = z.infer<typeof RoleSchema>;

export const PrincipalSchema = z.object({
  user_id: z.string().min(1),
  company_id: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  role: RoleSchema,
  rep_code: z.string().nullable(),
});
export type Principal = z.infer<typeof PrincipalSchema>;

export interface RolePolicy {
  allowedObjects: readonly OntologyObjectType[];
  allowedPlaybooksRead: readonly PlaybookName[];
  allowedPlaybooksApprove: readonly PlaybookName[];
  hiddenFields: readonly string[];
  requireRepFilter: boolean;
  canAccessOps: boolean;
  /** True only for roles permitted to author business-ontology schemas, formulas, triggers, and business-data API keys. */
  canAuthorOntology: boolean;
}

export const ROLE_POLICIES: Record<Role, RolePolicy> = {
  owner: {
    allowedObjects: [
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
    ],
    allowedPlaybooksRead: [
      'overdue_invoices',
      'dormant_accounts',
      'credit_limit_breach',
      'stockout_risk',
      'margin_erosion',
    ],
    allowedPlaybooksApprove: [
      'overdue_invoices',
      'dormant_accounts',
      'credit_limit_breach',
      'stockout_risk',
      'margin_erosion',
    ],
    hiddenFields: [],
    requireRepFilter: false,
    canAccessOps: true,
    canAuthorOntology: true,
  },
  credit_control: {
    allowedObjects: [
      'customer',
      'account',
      'contact',
      'rep',
      'order',
      'order_line',
      'invoice',
      'payment',
    ],
    allowedPlaybooksRead: ['overdue_invoices', 'credit_limit_breach'],
    allowedPlaybooksApprove: ['overdue_invoices', 'credit_limit_breach'],
    hiddenFields: ['cost', 'cost_at_sale', 'gross_margin_12m', 'stock_value'],
    requireRepFilter: false,
    canAccessOps: false,
    canAuthorOntology: false,
  },
  sales_rep: {
    allowedObjects: [
      'customer',
      'account',
      'contact',
      'rep',
      'product',
      'order',
      'order_line',
      'invoice',
    ],
    allowedPlaybooksRead: ['dormant_accounts', 'overdue_invoices', 'stockout_risk'],
    allowedPlaybooksApprove: ['dormant_accounts'],
    hiddenFields: [
      'cost',
      'cost_at_sale',
      'gross_margin_12m',
      'stock_value',
      'credit_limit',
      'credit_used',
    ],
    requireRepFilter: true,
    canAccessOps: false,
    canAuthorOntology: false,
  },
  admin: {
    allowedObjects: [],
    allowedPlaybooksRead: [],
    allowedPlaybooksApprove: [],
    hiddenFields: [
      'cost',
      'cost_at_sale',
      'gross_margin_12m',
      'stock_value',
      'credit_limit',
      'credit_used',
    ],
    requireRepFilter: false,
    canAccessOps: true,
    canAuthorOntology: false,
  },
};

export interface RowFilter {
  company_id: string;
  rep_code?: string;
}

export function getRowFilter(principal: Principal): RowFilter {
  const policy = ROLE_POLICIES[principal.role];
  if (policy.requireRepFilter) {
    if (!principal.rep_code) {
      throw new Error(`Principal ${principal.user_id} with role sales_rep is missing rep_code`);
    }
    return {
      company_id: principal.company_id,
      rep_code: principal.rep_code,
    };
  }
  return {
    company_id: principal.company_id,
  };
}

export function canReadObjectType(role: Role, objectType: OntologyObjectType): boolean {
  return ROLE_POLICIES[role].allowedObjects.includes(objectType);
}

export function canReadPlaybook(role: Role, playbook: PlaybookName): boolean {
  return ROLE_POLICIES[role].allowedPlaybooksRead.includes(playbook);
}

export function canApprovePlaybook(role: Role, playbook: PlaybookName): boolean {
  return ROLE_POLICIES[role].allowedPlaybooksApprove.includes(playbook);
}

export function canAccessOps(role: Role): boolean {
  return ROLE_POLICIES[role].canAccessOps;
}

export function canAuthorOntology(role: Role): boolean {
  return ROLE_POLICIES[role].canAuthorOntology;
}

/**
 * Recursively strips any field forbidden for the principal's role before JSON serialization.
 */
export function stripHiddenFields<T>(role: Role, value: T): T {
  const hidden = new Set(ROLE_POLICIES[role].hiddenFields);
  if (hidden.size === 0 || value === null || value === undefined) {
    return value;
  }

  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node !== null && typeof node === 'object') {
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (hidden.has(k)) {
          continue;
        }
        result[k] = walk(v);
      }
      return result;
    }
    return node;
  };

  return walk(value) as T;
}

const OBJECT_FIELDS: Record<OntologyObjectType, readonly string[]> = {
  customer: ['id', 'name', 'postcode', 'terms_days', 'credit_limit', 'max_discount', 'rep_code', 'sources'],
  account: ['id', 'customer_id', 'erp_account_no', 'source_system', 'source'],
  contact: ['id', 'customer_id', 'person', 'email', 'phone', 'notes', 'is_primary', 'source'],
  rep: ['id', 'code', 'name', 'user_id'],
  product: ['id', 'sku', 'description', 'category', 'sell_price', 'cost', 'stock_qty', 'supplier_id', 'source'],
  supplier: ['id', 'code', 'name', 'lead_time_days', 'source'],
  order: ['id', 'customer_id', 'order_number', 'order_date', 'total_amount', 'source'],
  order_line: ['id', 'order_id', 'customer_id', 'product_id', 'sku', 'qty', 'unit_price', 'discount_pct', 'cost_at_sale', 'line_total', 'source'],
  invoice: ['id', 'customer_id', 'invoice_number', 'invoice_date', 'due_date', 'amount', 'open_balance', 'source'],
  payment: ['id', 'invoice_id', 'customer_id', 'payment_date', 'amount', 'source'],
};

export function getOntologyMetadataForRole(role: Role) {
  const policy = ROLE_POLICIES[role];
  const hidden = new Set(policy.hiddenFields);

  const objectTypes = policy.allowedObjects.map((type) => ({
    type,
    fields: OBJECT_FIELDS[type].filter((field) => !hidden.has(field)),
  }));

  const functions = ALL_DERIVED_FUNCTIONS.filter(
    (fn) =>
      !hidden.has(fn.name) &&
      policy.allowedObjects.includes(fn.object as OntologyObjectType),
  ).map(({ name, object, description }) => ({
    name,
    object,
    description,
  }));

  const actionTypes = policy.allowedPlaybooksRead.map((playbook) => ({
    playbook,
    action_type: 'send_email' as const,
    can_approve: policy.allowedPlaybooksApprove.includes(playbook),
  }));

  return {
    role,
    row_scoped_to_rep: policy.requireRepFilter,
    object_types: objectTypes,
    derived_functions: functions,
    action_types: actionTypes,
  };
}
