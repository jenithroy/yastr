import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  canAuthorOntology,
  canReadObjectType,
  getRowFilter,
  IsoDateSchema,
  type Principal,
  type Role,
} from '@yastr/ontology';
import {
  crmCustomers,
  crmProducts,
  crmSuppliers,
  ontologyPropertyDefs,
  ontologyPropertyValues,
} from '../db/schema.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';

export type ExtensibleObjectType = 'customer' | 'product' | 'supplier';
export type CustomPropertyValueType = 'string' | 'number' | 'boolean' | 'enum' | 'date';
export type CustomPropertyScalar = string | number | boolean;

const RESERVED_KEYS = new Set([
  'id',
  'company_id',
  'name',
  'postcode',
  'terms_days',
  'credit_limit',
  'credit_used',
  'max_discount',
  'rep_code',
  'sku',
  'description',
  'category',
  'sell_price',
  'cost',
  'stock_qty',
  'reorder_point',
  'supplier_id',
  'code',
  'email',
  'lead_time_days',
  'source_system',
  'dispute_paused',
  'gross_margin_12m',
]);

export const CreatePropertyDefInputSchema = z
  .object({
    object_type: z.enum(['customer', 'product', 'supplier']),
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,40}$/, 'Key must be lowercase snake_case (2-41 chars)'),
    label: z.string().trim().min(1).max(80),
    value_type: z.enum(['string', 'number', 'boolean', 'enum', 'date']),
    enum_options: z.array(z.string().trim().min(1).max(60)).max(25).optional(),
    hidden_roles: z.array(z.enum(['credit_control', 'sales_rep'])).max(2).optional().default([]),
    description: z.string().trim().max(240).optional(),
  })
  .refine(
    (d) => d.value_type !== 'enum' || (Array.isArray(d.enum_options) && d.enum_options.length >= 2),
    { message: 'Enum properties require at least 2 options' },
  )
  .refine((d) => !RESERVED_KEYS.has(d.key), {
    message: 'Property key conflicts with a built-in ontology field',
  });

export interface PropertyDefRecord {
  id: string;
  object_type: ExtensibleObjectType;
  key: string;
  label: string;
  value_type: CustomPropertyValueType;
  enum_options: string[];
  hidden_roles: Role[];
  description: string | null;
  template_var: string;
  created_at: string;
}

export interface EntityCustomPropertyEntry {
  key: string;
  label: string;
  value_type: CustomPropertyValueType;
  enum_options: string[];
  value: CustomPropertyScalar | null;
  updated_at: string | null;
}

function safeParseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function safeParseScalar(raw: string): CustomPropertyScalar | null {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function validatePropertyValue(
  def: { value_type: CustomPropertyValueType; enum_options: string[] },
  raw: unknown,
): { ok: true; value: CustomPropertyScalar } | { ok: false; error: string } {
  if (def.value_type === 'string') {
    if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 500) {
      return { ok: false, error: 'Expected a non-empty string (max 500 chars)' };
    }
    return { ok: true, value: raw.trim() };
  }
  if (def.value_type === 'number') {
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(num)) {
      return { ok: false, error: 'Expected a valid finite number' };
    }
    return { ok: true, value: num };
  }
  if (def.value_type === 'boolean') {
    if (typeof raw === 'boolean') return { ok: true, value: raw };
    if (raw === 'true') return { ok: true, value: true };
    if (raw === 'false') return { ok: true, value: false };
    return { ok: false, error: 'Expected a boolean (true or false)' };
  }
  if (def.value_type === 'date') {
    const parsed = IsoDateSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, error: 'Expected an ISO date (YYYY-MM-DD)' };
    }
    return { ok: true, value: parsed.data };
  }
  // enum
  if (typeof raw !== 'string' || !def.enum_options.includes(raw)) {
    return { ok: false, error: `Value must be one of: ${def.enum_options.join(', ')}` };
  }
  return { ok: true, value: raw };
}

/**
 * Lists custom property definitions for a company.
 * Owners & admins see all definitions (including hidden_roles config);
 * non-ops roles only see definitions visible to their role.
 */
export async function listPropertyDefs(
  d1: D1Database,
  companyId: string,
  role: Role,
  objectType?: ExtensibleObjectType,
): Promise<{ visible: PropertyDefRecord[]; hiddenCountByType: Record<ExtensibleObjectType, number> }> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(ontologyPropertyDefs)
    .where(
      objectType
        ? and(
            eq(ontologyPropertyDefs.companyId, companyId),
            eq(ontologyPropertyDefs.objectType, objectType),
          )
        : eq(ontologyPropertyDefs.companyId, companyId),
    )
    .orderBy(asc(ontologyPropertyDefs.objectType), asc(ontologyPropertyDefs.key));

  const canSeeMasked = canAuthorOntology(role);
  const hiddenCountByType: Record<ExtensibleObjectType, number> = {
    customer: 0,
    product: 0,
    supplier: 0,
  };
  const visible: PropertyDefRecord[] = [];

  for (const r of rows) {
    const hiddenRoles = safeParseArray<Role>(r.hiddenRolesJson);
    const isHidden = !canSeeMasked && (hiddenRoles.includes(role) || !canReadObjectType(role, r.objectType));
    if (isHidden) {
      hiddenCountByType[r.objectType] += 1;
      continue;
    }
    visible.push({
      id: r.id,
      object_type: r.objectType,
      key: r.key,
      label: r.label,
      value_type: r.valueType,
      enum_options: safeParseArray<string>(r.enumOptionsJson),
      hidden_roles: hiddenRoles,
      description: r.description,
      template_var: `{{custom_${r.key}}}`,
      created_at: r.createdAt,
    });
  }

  return { visible, hiddenCountByType };
}

export async function createPropertyDef(
  d1: D1Database,
  principal: Principal,
  input: z.infer<typeof CreatePropertyDefInputSchema>,
): Promise<PropertyDefRecord> {
  const id = randomId('pdef');
  const now = new Date().toISOString();
  const enumOptions = input.value_type === 'enum' ? [...new Set(input.enum_options ?? [])] : [];
  const hiddenRoles = [...new Set(input.hidden_roles ?? [])];

  await d1
    .prepare(
      `INSERT INTO ontology_property_defs
       (id, company_id, object_type, key, label, value_type, enum_options_json, hidden_roles_json, description, created_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    .bind(
      id,
      principal.company_id,
      input.object_type,
      input.key,
      input.label,
      input.value_type,
      enumOptions.length > 0 ? JSON.stringify(enumOptions) : null,
      JSON.stringify(hiddenRoles),
      input.description ?? null,
      principal.user_id,
      now,
    )
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_property_defined',
    resourceType: 'ontology_property_def',
    resourceId: id,
    metadata: {
      object_type: input.object_type,
      key: input.key,
      value_type: input.value_type,
      hidden_roles: hiddenRoles,
    },
  });

  return {
    id,
    object_type: input.object_type,
    key: input.key,
    label: input.label,
    value_type: input.value_type,
    enum_options: enumOptions,
    hidden_roles: hiddenRoles,
    description: input.description ?? null,
    template_var: `{{custom_${input.key}}}`,
    created_at: now,
  };
}

export async function deletePropertyDef(
  d1: D1Database,
  principal: Principal,
  defId: string,
): Promise<boolean> {
  const db = drizzle(d1);
  const [existing] = await db
    .select()
    .from(ontologyPropertyDefs)
    .where(and(eq(ontologyPropertyDefs.companyId, principal.company_id), eq(ontologyPropertyDefs.id, defId)))
    .limit(1);

  if (!existing) return false;

  await d1
    .prepare(
      `DELETE FROM ontology_property_values
       WHERE company_id = ?1 AND object_type = ?2 AND property_key = ?3`,
    )
    .bind(principal.company_id, existing.objectType, existing.key)
    .run();

  await d1
    .prepare(`DELETE FROM ontology_property_defs WHERE company_id = ?1 AND id = ?2`)
    .bind(principal.company_id, defId)
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_property_deleted',
    resourceType: 'ontology_property_def',
    resourceId: defId,
    metadata: { object_type: existing.objectType, key: existing.key },
  });

  return true;
}

export async function getEntityCustomProperties(
  d1: D1Database,
  principal: Principal,
  objectType: ExtensibleObjectType,
  objectId: string,
): Promise<EntityCustomPropertyEntry[]> {
  const [{ visible: defs }, vals] = await Promise.all([
    listPropertyDefs(d1, principal.company_id, principal.role, objectType),
    drizzle(d1)
      .select()
      .from(ontologyPropertyValues)
      .where(
        and(
          eq(ontologyPropertyValues.companyId, principal.company_id),
          eq(ontologyPropertyValues.objectType, objectType),
          eq(ontologyPropertyValues.objectId, objectId),
        ),
      ),
  ]);

  const valMap = new Map(vals.map((v) => [v.propertyKey, v]));
  return defs.map((d) => {
    const v = valMap.get(d.key);
    return {
      key: d.key,
      label: d.label,
      value_type: d.value_type,
      enum_options: d.enum_options,
      value: v ? safeParseScalar(v.valueJson) : null,
      updated_at: v?.updatedAt ?? null,
    };
  });
}

export async function setEntityCustomProperty(
  d1: D1Database,
  principal: Principal,
  objectType: ExtensibleObjectType,
  objectId: string,
  propertyKey: string,
  rawValue: unknown,
): Promise<{ ok: true; key: string; value: CustomPropertyScalar | null; updated_at: string } | { ok: false; status: 400 | 403 | 404; error: string }> {
  if (!canReadObjectType(principal.role, objectType)) {
    return { ok: false, status: 403, error: `Forbidden: role ${principal.role} cannot access ${objectType}` };
  }

  const db = drizzle(d1);
  const rowFilter = getRowFilter(principal);

  // Verify entity exists and caller is allowed to touch it (including rep_code row filter!)
  if (objectType === 'customer') {
    const [cust] = await db
      .select({ id: crmCustomers.id, repCode: crmCustomers.repCode })
      .from(crmCustomers)
      .where(and(eq(crmCustomers.companyId, rowFilter.company_id), eq(crmCustomers.id, objectId)))
      .limit(1);
    if (!cust || (rowFilter.rep_code && cust.repCode !== rowFilter.rep_code)) {
      return { ok: false, status: 404, error: 'Customer not found' };
    }
  } else if (objectType === 'product') {
    const [prod] = await db
      .select({ id: crmProducts.id })
      .from(crmProducts)
      .where(and(eq(crmProducts.companyId, rowFilter.company_id), eq(crmProducts.id, objectId)))
      .limit(1);
    if (!prod) return { ok: false, status: 404, error: 'Product not found' };
  } else {
    const [sup] = await db
      .select({ id: crmSuppliers.id })
      .from(crmSuppliers)
      .where(and(eq(crmSuppliers.companyId, rowFilter.company_id), eq(crmSuppliers.id, objectId)))
      .limit(1);
    if (!sup) return { ok: false, status: 404, error: 'Supplier not found' };
  }

  // Load definition and enforce role visibility mask
  const [defRow] = await db
    .select()
    .from(ontologyPropertyDefs)
    .where(
      and(
        eq(ontologyPropertyDefs.companyId, principal.company_id),
        eq(ontologyPropertyDefs.objectType, objectType),
        eq(ontologyPropertyDefs.key, propertyKey),
      ),
    )
    .limit(1);

  if (!defRow) {
    return { ok: false, status: 404, error: `Custom property "${propertyKey}" is not defined on ${objectType}` };
  }

  const hiddenRoles = safeParseArray<Role>(defRow.hiddenRolesJson);
  if (!canAuthorOntology(principal.role) && hiddenRoles.includes(principal.role)) {
    return { ok: false, status: 403, error: `Forbidden: property "${propertyKey}" is restricted for your role` };
  }

  const now = new Date().toISOString();

  // Setting null / empty string clears the value
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    await d1
      .prepare(
        `DELETE FROM ontology_property_values
         WHERE company_id = ?1 AND object_type = ?2 AND object_id = ?3 AND property_key = ?4`,
      )
      .bind(principal.company_id, objectType, objectId, propertyKey)
      .run();
    return { ok: true, key: propertyKey, value: null, updated_at: now };
  }

  const validation = validatePropertyValue(
    {
      value_type: defRow.valueType,
      enum_options: safeParseArray<string>(defRow.enumOptionsJson),
    },
    rawValue,
  );
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  await d1
    .prepare(
      `INSERT INTO ontology_property_values
       (company_id, object_type, object_id, property_key, value_json, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(company_id, object_type, object_id, property_key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(
      principal.company_id,
      objectType,
      objectId,
      propertyKey,
      JSON.stringify(validation.value),
      principal.user_id,
      now,
    )
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_property_value_set',
    resourceType: objectType,
    resourceId: objectId,
    metadata: { property_key: propertyKey, value: validation.value },
  });

  return { ok: true, key: propertyKey, value: validation.value, updated_at: now };
}

/**
 * Batch-loads all custom property values for an object_type as template variables
 * (`custom_<key>`) for deterministic interpolation inside compiled playbooks.
 */
export async function loadCustomTemplateVarsByObjectId(
  d1: D1Database,
  companyId: string,
  objectType: ExtensibleObjectType,
): Promise<Map<string, Record<string, string | number>>> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(ontologyPropertyValues)
    .where(
      and(
        eq(ontologyPropertyValues.companyId, companyId),
        eq(ontologyPropertyValues.objectType, objectType),
      ),
    );

  const map = new Map<string, Record<string, string | number>>();
  for (const r of rows) {
    const val = safeParseScalar(r.valueJson);
    if (val === null) continue;
    const bag = map.get(r.objectId) ?? {};
    bag[`custom_${r.propertyKey}`] = typeof val === 'boolean' ? (val ? 'Yes' : 'No') : val;
    map.set(r.objectId, bag);
  }
  return map;
}
