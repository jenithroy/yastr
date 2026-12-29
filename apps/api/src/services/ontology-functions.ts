import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  canAuthorOntology,
  canReadObjectType,
  evaluateFormula,
  formatDerivedValue,
  parseFormula,
  ROLE_POLICIES,
  type DerivedOutputUnit,
  type FormulaDependencies,
  type Principal,
  type Role,
} from '@yastr/ontology';
import { ontologyDerivedFunctions, ontologyPropertyDefs } from '../db/schema.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import type { ExtensibleObjectType } from './ontology-properties.js';

export const ALLOWED_FORMULA_FIELDS: Record<ExtensibleObjectType, readonly string[]> = {
  customer: [
    'terms_days',
    'credit_limit_gbp',
    'open_balance_gbp',
    'overdue_balance_gbp',
    'open_invoices_count',
    'orders_count',
    'dispute_paused',
  ],
  product: [
    'sell_price_gbp',
    'cost_gbp',
    'gross_margin_12m',
    'stock_qty',
    'reorder_point',
    'unit_profit_gbp',
  ],
  supplier: ['lead_time_days', 'products_count'],
};

/** Maps formula field aliases back to canonical policy hiddenFields names. */
const FORMULA_FIELD_POLICY_MAP: Record<string, string> = {
  credit_limit_gbp: 'credit_limit',
  cost_gbp: 'cost',
  unit_profit_gbp: 'cost',
  gross_margin_12m: 'gross_margin_12m',
};

export const CreateDerivedFunctionInputSchema = z.object({
  object_type: z.enum(['customer', 'product', 'supplier']),
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, 'Key must be lowercase snake_case (2-41 chars)'),
  label: z.string().trim().min(1).max(80),
  expression: z.string().trim().min(1).max(300),
  output_unit: z.enum(['number', 'gbp', 'pct', 'days', 'ratio']).optional().default('number'),
  hidden_roles: z.array(z.enum(['credit_control', 'sales_rep'])).max(2).optional().default([]),
  description: z.string().trim().max(240).optional(),
});

export interface DerivedFunctionRecord {
  id: string;
  object_type: ExtensibleObjectType;
  key: string;
  label: string;
  expression: string;
  output_unit: DerivedOutputUnit;
  hidden_roles: Role[];
  auto_masked_roles: Role[];
  dependencies: FormulaDependencies;
  description: string | null;
  template_var: string;
  filter_field: string;
  created_at: string;
}

export interface EvaluatedDerivedFunction {
  key: string;
  label: string;
  expression: string;
  output_unit: DerivedOutputUnit;
  value: number | null;
  formatted: string;
}

function safeParseRoleArray(raw: string | null | undefined): Role[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Role[]) : [];
  } catch {
    return [];
  }
}

/**
 * Computes roles automatically prevented from reading a derived function because
 * one of its AST dependencies references a role-hidden built-in field or a role-masked custom property.
 */
function computeAutoMaskedRoles(
  deps: FormulaDependencies,
  customHiddenByKey: Map<string, Role[]>,
): Role[] {
  const nonOpsRoles: Role[] = ['sales_rep', 'credit_control'];
  const masked = new Set<Role>();

  for (const role of nonOpsRoles) {
    const hiddenBuiltIns = ROLE_POLICIES[role].hiddenFields;
    for (const f of deps.builtInFields) {
      const policyField = FORMULA_FIELD_POLICY_MAP[f] ?? f;
      if (hiddenBuiltIns.includes(policyField)) {
        masked.add(role);
      }
    }
    for (const ck of deps.customKeys) {
      const ch = customHiddenByKey.get(ck) ?? [];
      if (ch.includes(role)) {
        masked.add(role);
      }
    }
  }
  return [...masked];
}

export async function listDerivedFunctions(
  d1: D1Database,
  companyId: string,
  role: Role,
  objectType?: ExtensibleObjectType,
): Promise<{
  visible: DerivedFunctionRecord[];
  allKeysByType: Record<ExtensibleObjectType, Set<string>>;
  hiddenCountByType: Record<ExtensibleObjectType, number>;
}> {
  const db = drizzle(d1);
  const [fnRows, propRows] = await Promise.all([
    db
      .select()
      .from(ontologyDerivedFunctions)
      .where(
        objectType
          ? and(
              eq(ontologyDerivedFunctions.companyId, companyId),
              eq(ontologyDerivedFunctions.objectType, objectType),
            )
          : eq(ontologyDerivedFunctions.companyId, companyId),
      )
      .orderBy(asc(ontologyDerivedFunctions.objectType), asc(ontologyDerivedFunctions.key)),
    db
      .select({
        objectType: ontologyPropertyDefs.objectType,
        key: ontologyPropertyDefs.key,
        hiddenRolesJson: ontologyPropertyDefs.hiddenRolesJson,
      })
      .from(ontologyPropertyDefs)
      .where(eq(ontologyPropertyDefs.companyId, companyId)),
  ]);

  const customHiddenByType = new Map<ExtensibleObjectType, Map<string, Role[]>>();
  for (const p of propRows) {
    const m = customHiddenByType.get(p.objectType) ?? new Map<string, Role[]>();
    m.set(p.key, safeParseRoleArray(p.hiddenRolesJson));
    customHiddenByType.set(p.objectType, m);
  }

  const canSeeMasked = canAuthorOntology(role);
  const visible: DerivedFunctionRecord[] = [];
  const hiddenCountByType: Record<ExtensibleObjectType, number> = {
    customer: 0,
    product: 0,
    supplier: 0,
  };
  const allKeysByType: Record<ExtensibleObjectType, Set<string>> = {
    customer: new Set(),
    product: new Set(),
    supplier: new Set(),
  };

  for (const r of fnRows) {
    allKeysByType[r.objectType].add(r.key);
    const parsed = parseFormula(r.expression);
    const deps: FormulaDependencies = parsed.ok
      ? parsed.dependencies
      : { builtInFields: [], customKeys: [] };
    const explicitHidden = safeParseRoleArray(r.hiddenRolesJson);
    const autoMasked = computeAutoMaskedRoles(
      deps,
      customHiddenByType.get(r.objectType) ?? new Map(),
    );
    const effectiveHidden = new Set<Role>([...explicitHidden, ...autoMasked]);

    if (!canSeeMasked && (effectiveHidden.has(role) || !canReadObjectType(role, r.objectType))) {
      hiddenCountByType[r.objectType] += 1;
      continue;
    }

    visible.push({
      id: r.id,
      object_type: r.objectType,
      key: r.key,
      label: r.label,
      expression: r.expression,
      output_unit: r.outputUnit,
      hidden_roles: explicitHidden,
      auto_masked_roles: autoMasked,
      dependencies: deps,
      description: r.description,
      template_var: `{{derived_${r.key}}}`,
      filter_field: `derived.${r.key}`,
      created_at: r.createdAt,
    });
  }

  return { visible, allKeysByType, hiddenCountByType };
}

export async function createDerivedFunction(
  d1: D1Database,
  principal: Principal,
  input: z.infer<typeof CreateDerivedFunctionInputSchema>,
): Promise<{ ok: true; record: DerivedFunctionRecord } | { ok: false; status: 400 | 409; error: string }> {
  const parsed = parseFormula(input.expression);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }

  const allowedFields = ALLOWED_FORMULA_FIELDS[input.object_type];
  const unknownBuiltIn = parsed.dependencies.builtInFields.filter(
    (f) => !allowedFields.includes(f),
  );
  if (unknownBuiltIn.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Unknown field(s) for ${input.object_type}: ${unknownBuiltIn.join(', ')}. Allowed: ${allowedFields.join(', ')}`,
    };
  }

  // Validate referenced custom.<key> properties exist and are numeric/boolean
  const db = drizzle(d1);
  const propRows = await db
    .select()
    .from(ontologyPropertyDefs)
    .where(
      and(
        eq(ontologyPropertyDefs.companyId, principal.company_id),
        eq(ontologyPropertyDefs.objectType, input.object_type),
      ),
    );
  const propByKey = new Map(propRows.map((p) => [p.key, p]));
  const customHiddenMap = new Map<string, Role[]>();
  for (const p of propRows) {
    customHiddenMap.set(p.key, safeParseRoleArray(p.hiddenRolesJson));
  }

  for (const ck of parsed.dependencies.customKeys) {
    const def = propByKey.get(ck);
    if (!def) {
      return {
        ok: false,
        status: 400,
        error: `Referenced custom property "custom.${ck}" is not defined on ${input.object_type}`,
      };
    }
    if (def.valueType !== 'number' && def.valueType !== 'boolean') {
      return {
        ok: false,
        status: 400,
        error: `Formula references "custom.${ck}" which is type "${def.valueType}" (only number/boolean supported in formulas)`,
      };
    }
  }

  const id = randomId('dfn');
  const now = new Date().toISOString();
  const hiddenRoles = [...new Set(input.hidden_roles ?? [])];

  try {
    await d1
      .prepare(
        `INSERT INTO ontology_derived_functions
         (id, company_id, object_type, key, label, expression, output_unit, hidden_roles_json, description, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
      )
      .bind(
        id,
        principal.company_id,
        input.object_type,
        input.key,
        input.label,
        input.expression,
        input.output_unit,
        JSON.stringify(hiddenRoles),
        input.description ?? null,
        principal.user_id,
        now,
      )
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return {
        ok: false,
        status: 409,
        error: `Derived function "${input.key}" already exists on ${input.object_type}`,
      };
    }
    throw err;
  }

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_derived_function_created',
    resourceType: 'ontology_derived_function',
    resourceId: id,
    metadata: {
      object_type: input.object_type,
      key: input.key,
      expression: input.expression,
      output_unit: input.output_unit,
      hidden_roles: hiddenRoles,
    },
  });

  const autoMasked = computeAutoMaskedRoles(parsed.dependencies, customHiddenMap);

  return {
    ok: true,
    record: {
      id,
      object_type: input.object_type,
      key: input.key,
      label: input.label,
      expression: input.expression,
      output_unit: input.output_unit,
      hidden_roles: hiddenRoles,
      auto_masked_roles: autoMasked,
      dependencies: parsed.dependencies,
      description: input.description ?? null,
      template_var: `{{derived_${input.key}}}`,
      filter_field: `derived.${input.key}`,
      created_at: now,
    },
  };
}

export async function deleteDerivedFunction(
  d1: D1Database,
  principal: Principal,
  fnId: string,
): Promise<boolean> {
  const db = drizzle(d1);
  const [existing] = await db
    .select()
    .from(ontologyDerivedFunctions)
    .where(
      and(
        eq(ontologyDerivedFunctions.companyId, principal.company_id),
        eq(ontologyDerivedFunctions.id, fnId),
      ),
    )
    .limit(1);
  if (!existing) return false;

  await d1
    .prepare(`DELETE FROM ontology_derived_functions WHERE company_id = ?1 AND id = ?2`)
    .bind(principal.company_id, fnId)
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_derived_function_deleted',
    resourceType: 'ontology_derived_function',
    resourceId: fnId,
    metadata: { object_type: existing.objectType, key: existing.key },
  });

  return true;
}

/**
 * Evaluates a list of visible derived functions against a single entity's numeric scope.
 */
export function evaluateDerivedFunctionsForEntity(
  defs: DerivedFunctionRecord[],
  scope: Record<string, number | boolean | null | undefined>,
): EvaluatedDerivedFunction[] {
  return defs.map((def) => {
    const parsed = parseFormula(def.expression);
    const value = parsed.ok ? evaluateFormula(parsed.ast, scope) : null;
    return {
      key: def.key,
      label: def.label,
      expression: def.expression,
      output_unit: def.output_unit,
      value,
      formatted: formatDerivedValue(value, def.output_unit),
    };
  });
}

/**
 * Computes template variables (`derived_<key>`) for a single entity given its formula definitions & scope.
 */
export function computeDerivedTemplateVars(
  defs: DerivedFunctionRecord[],
  scope: Record<string, number | boolean | null | undefined>,
): Record<string, string | number> {
  const vars: Record<string, string | number> = {};
  for (const ev of evaluateDerivedFunctionsForEntity(defs, scope)) {
    if (ev.value !== null) {
      vars[`derived_${ev.key}`] = ev.formatted;
    }
  }
  return vars;
}
