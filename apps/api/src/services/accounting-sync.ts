import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  accountingConnections,
  accountingSyncRuns,
  crmInvoices,
} from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId, sha256Hex } from '../lib/crypto.js';
import { decryptSecret, encryptSecret } from '../lib/secrets.js';
import {
  resolveGoldenCustomerId,
  runNativeDqGates,
  type DqGateResult,
} from './dq-gates.js';
import { raiseAlert, resolveAlerts, utcDay } from './alerts.js';
import {
  compileNativePlaybooks,
  type NativeCompileSummary,
  resolveNativePaymentOutcome,
} from './native-compiler.js';

export type AccountingProvider = 'xero' | 'quickbooks' | 'sage';

export interface ExternalCustomer {
  external_id: string;
  name: string;
  postcode: string;
  terms_days: number;
  credit_limit_pence: number;
  contact_person?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
}

export interface ExternalInvoice {
  external_id: string;
  customer_external_id: string;
  customer_name: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  amount_pence: number;
  open_balance_pence: number;
  status: 'open' | 'partial' | 'paid' | 'void';
}

export interface ExternalPayment {
  external_id: string;
  invoice_external_id: string;
  payment_date: string;
  amount_pence: number;
  reference?: string | null;
}

export interface AccountingSyncResult {
  run_id: string;
  provider: AccountingProvider;
  status: 'succeeded' | 'failed';
  customers_synced: number;
  invoices_synced: number;
  payments_synced: number;
  outcomes_recovered: number;
  dq_gates?: DqGateResult;
  compile?: NativeCompileSummary;
  error_message?: string;
}

function getFetcher(env: Env): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  if (env.OAUTH_FETCH) {
    return (input, init) => env.OAUTH_FETCH!.fetch(input, init);
  }
  return (input, init) => fetch(input, init);
}

function toPence(amount: unknown): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

function normalizeIsoDate(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  // Xero JSON date format: /Date(1700000000000+0000)/
  const xeroMatch = /^\/Date\((\d+)/.exec(trimmed);
  if (xeroMatch?.[1]) {
    const ms = Number.parseInt(xeroMatch[1], 10);
    if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return fallback;
}

export function getAccountingOAuthCredentials(
  env: Env,
  provider: AccountingProvider,
): { clientId: string; clientSecret: string } {
  if (provider === 'xero') {
    const clientId = env.XERO_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.XERO_CLIENT_SECRET?.trim() ?? '';
    if (!clientId || !clientSecret) {
      throw new Error('XERO_CLIENT_ID and XERO_CLIENT_SECRET are required for Xero OAuth');
    }
    return { clientId, clientSecret };
  }
  if (provider === 'quickbooks') {
    const clientId = env.QBO_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.QBO_CLIENT_SECRET?.trim() ?? '';
    if (!clientId || !clientSecret) {
      throw new Error('QBO_CLIENT_ID and QBO_CLIENT_SECRET are required for QuickBooks OAuth');
    }
    return { clientId, clientSecret };
  }
  const clientId = env.SAGE_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.SAGE_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) {
    throw new Error('SAGE_CLIENT_ID and SAGE_CLIENT_SECRET are required for Sage OAuth');
  }
  return { clientId, clientSecret };
}

export function buildAccountingAuthorizeUrl(
  provider: AccountingProvider,
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  if (provider === 'xero') {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'offline_access accounting.contacts.read accounting.transactions.read',
      state,
    });
    return `https://login.xero.com/identity/connect/authorize?${params.toString()}`;
  }
  if (provider === 'quickbooks') {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'com.intuit.quickbooks.accounting',
      state,
    });
    return `https://appcenter.intuit.com/connect/oauth2?${params.toString()}`;
  }
  const params = new URLSearchParams({
    filter: 'apiv3.1',
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'readonly',
    state,
  });
  return `https://www.sageone.com/oauth2/auth/central?${params.toString()}`;
}

function getAccountingTokenEndpoint(provider: AccountingProvider): string {
  if (provider === 'xero') return 'https://identity.xero.com/connect/token';
  if (provider === 'quickbooks') return 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
  return 'https://oauth.accounting.sage.com/token';
}

export async function exchangeAccountingCode(
  env: Env,
  provider: AccountingProvider,
  code: string,
  redirectUri: string,
): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  tenant_id?: string | null;
  tenant_name?: string | null;
}> {
  const { clientId, clientSecret } = getAccountingOAuthCredentials(env, provider);
  const fetcher = getFetcher(env);

  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  if (provider === 'xero' || provider === 'quickbooks') {
    headers.authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
  } else {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }

  const res = await fetcher(getAccountingTokenEndpoint(provider), {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Accounting OAuth code exchange failed (${provider} ${res.status}): ${errText.slice(0, 300)}`);
  }

  const payload = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!payload.access_token) {
    throw new Error(`Accounting OAuth (${provider}) did not return an access_token`);
  }

  let tenantId: string | null = null;
  let tenantName: string | null = null;

  // Xero requires calling /connections to discover the authorised organisation tenantId
  if (provider === 'xero') {
    const connRes = await fetcher('https://api.xero.com/connections', {
      headers: {
        authorization: `Bearer ${payload.access_token}`,
        accept: 'application/json',
      },
    });
    if (connRes.ok) {
      const conns = (await connRes.json()) as Array<{ tenantId?: string; tenantName?: string }>;
      tenantId = conns[0]?.tenantId ?? null;
      tenantName = conns[0]?.tenantName ?? null;
    }
  }

  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_in: payload.expires_in,
    tenant_id: tenantId,
    tenant_name: tenantName,
  };
}

async function refreshAccountingToken(
  env: Env,
  companyId: string,
  provider: AccountingProvider,
  encryptedRefreshToken: string,
): Promise<string> {
  const encryptionKey = env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey) {
    throw new Error('TOKEN_ENCRYPTION_KEY secret is required to refresh accounting tokens');
  }

  const refreshToken = await decryptSecret(encryptedRefreshToken, encryptionKey);
  const { clientId, clientSecret } = getAccountingOAuthCredentials(env, provider);
  const fetcher = getFetcher(env);

  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  if (provider === 'xero' || provider === 'quickbooks') {
    headers.authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
  } else {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }

  const res = await fetcher(getAccountingTokenEndpoint(provider), {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const msg = `Accounting token refresh failed (${provider} ${res.status}): ${errText.slice(0, 300)}`;
    await drizzle(env.DB)
      .update(accountingConnections)
      .set({ status: 'error', lastError: msg, updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(accountingConnections.companyId, companyId),
          eq(accountingConnections.provider, provider),
        ),
      );
    throw new Error(msg);
  }

  const payload = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!payload.access_token) {
    throw new Error(`Accounting token refresh (${provider}) returned no access_token`);
  }

  const now = new Date();
  const expiresAt =
    typeof payload.expires_in === 'number' && payload.expires_in > 0
      ? new Date(now.getTime() + payload.expires_in * 1000).toISOString()
      : null;

  const nextEncAccess = await encryptSecret(payload.access_token, encryptionKey);
  const nextEncRefresh = payload.refresh_token
    ? await encryptSecret(payload.refresh_token, encryptionKey)
    : encryptedRefreshToken;

  await drizzle(env.DB)
    .update(accountingConnections)
    .set({
      encryptedAccessToken: nextEncAccess,
      encryptedRefreshToken: nextEncRefresh,
      tokenExpiresAt: expiresAt,
      status: 'connected',
      lastError: null,
      updatedAt: now.toISOString(),
    })
    .where(
      and(
        eq(accountingConnections.companyId, companyId),
        eq(accountingConnections.provider, provider),
      ),
    );

  return payload.access_token;
}

// ============================================================================
// PROVIDER DATA PULL ADAPTERS (Xero, QuickBooks Online, Sage)
// ============================================================================

const MAX_SYNC_PAGES = 20;
const XERO_PAGE_SIZE = 100;
const QBO_PAGE_SIZE = 200;
const SAGE_PAGE_SIZE = 200;

async function pullXeroData(
  env: Env,
  accessToken: string,
  tenantId: string | null,
  sinceIso: string | null,
): Promise<{
  customers: ExternalCustomer[];
  invoices: ExternalInvoice[];
  payments: ExternalPayment[];
}> {
  if (!tenantId) {
    throw new Error('Xero connection is missing tenant_id');
  }
  const fetcher = getFetcher(env);
  const headers: Record<string, string> = {
    authorization: `Bearer ${accessToken}`,
    'xero-tenant-id': tenantId,
    accept: 'application/json',
  };
  if (sinceIso) {
    headers['if-modified-since'] = new Date(sinceIso).toUTCString();
  }

  type XeroContact = {
    ContactID?: string;
    Name?: string;
    FirstName?: string;
    LastName?: string;
    EmailAddress?: string;
    Addresses?: Array<{ PostalCode?: string }>;
    Phones?: Array<{ PhoneNumber?: string }>;
    PaymentTerms?: { Sales?: { Day?: number } };
  };
  type XeroInvoice = {
    InvoiceID?: string;
    InvoiceNumber?: string;
    Contact?: { ContactID?: string; Name?: string };
    DateString?: string;
    Date?: string;
    DueDateString?: string;
    DueDate?: string;
    Total?: number;
    AmountDue?: number;
    AmountPaid?: number;
    Status?: string;
  };
  type XeroPayment = {
    PaymentID?: string;
    Invoice?: { InvoiceID?: string };
    Date?: string;
    Amount?: number;
    Reference?: string;
    Status?: string;
  };

  async function paginateXero<T>(
    baseUrl: string,
    key: 'Contacts' | 'Invoices' | 'Payments',
    label: string,
  ): Promise<T[]> {
    const all: T[] = [];
    const sep = baseUrl.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_SYNC_PAGES; page++) {
      const res = await fetcher(`${baseUrl}${sep}page=${page}`, { headers });
      if (!res.ok) throw new Error(`Xero ${label} fetch failed (${res.status})`);
      const json = (await res.json()) as Record<string, T[] | undefined>;
      const batch = json[key] ?? [];
      all.push(...batch);
      if (batch.length < XERO_PAGE_SIZE) break;
    }
    return all;
  }

  const [rawContacts, rawInvoices, rawPayments] = await Promise.all([
    paginateXero<XeroContact>('https://api.xero.com/api.xro/2.0/Contacts?where=IsCustomer==true', 'Contacts', 'Contacts'),
    paginateXero<XeroInvoice>('https://api.xero.com/api.xro/2.0/Invoices?where=Type=="ACCREC"', 'Invoices', 'Invoices'),
    paginateXero<XeroPayment>('https://api.xero.com/api.xro/2.0/Payments', 'Payments', 'Payments'),
  ]);

  const today = new Date().toISOString().slice(0, 10);

  const customers: ExternalCustomer[] = rawContacts
    .filter((c) => c.ContactID && c.Name)
    .map((c) => ({
      external_id: c.ContactID!,
      name: c.Name!.trim(),
      postcode: c.Addresses?.find((a) => a.PostalCode)?.PostalCode?.trim() ?? '',
      terms_days: Number(c.PaymentTerms?.Sales?.Day ?? 0) || 0,
      credit_limit_pence: 0,
      contact_person:
        [c.FirstName, c.LastName].filter(Boolean).join(' ').trim() || c.Name!.trim(),
      contact_email: c.EmailAddress?.trim().toLowerCase() || null,
      contact_phone: c.Phones?.find((p) => p.PhoneNumber)?.PhoneNumber?.trim() || null,
    }));

  const invoices: ExternalInvoice[] = rawInvoices
    .filter((i) => i.InvoiceID && i.Contact?.ContactID)
    .map((i) => {
      const amountPence = toPence(i.Total);
      const openBalancePence = i.Status === 'PAID' || i.Status === 'VOIDED' ? 0 : toPence(i.AmountDue);
      const status: 'open' | 'partial' | 'paid' | 'void' =
        i.Status === 'VOIDED' || i.Status === 'DELETED'
          ? 'void'
          : openBalancePence === 0
            ? 'paid'
            : openBalancePence < amountPence
              ? 'partial'
              : 'open';

      return {
        external_id: i.InvoiceID!,
        customer_external_id: i.Contact!.ContactID!,
        customer_name: i.Contact!.Name?.trim() || i.Contact!.ContactID!,
        invoice_number: i.InvoiceNumber?.trim() || `XERO-${i.InvoiceID!.slice(0, 8)}`,
        invoice_date: normalizeIsoDate(i.DateString ?? i.Date, today),
        due_date: normalizeIsoDate(i.DueDateString ?? i.DueDate, today),
        amount_pence: amountPence,
        open_balance_pence: openBalancePence,
        status,
      };
    });

  const payments: ExternalPayment[] = rawPayments
    .filter((p) => p.PaymentID && p.Invoice?.InvoiceID && p.Status !== 'DELETED')
    .map((p) => ({
      external_id: p.PaymentID!,
      invoice_external_id: p.Invoice!.InvoiceID!,
      payment_date: normalizeIsoDate(p.Date, today),
      amount_pence: toPence(p.Amount),
      reference: p.Reference?.trim() || null,
    }));

  return { customers, invoices, payments };
}

async function pullQuickBooksData(
  env: Env,
  accessToken: string,
  realmId: string | null,
  sinceIso: string | null,
): Promise<{
  customers: ExternalCustomer[];
  invoices: ExternalInvoice[];
  payments: ExternalPayment[];
}> {
  if (!realmId) {
    throw new Error('QuickBooks connection is missing realmId (tenant_id)');
  }
  const fetcher = getFetcher(env);
  const baseHost =
    env.QBO_ENVIRONMENT === 'production'
      ? 'https://quickbooks.api.intuit.com'
      : 'https://sandbox-quickbooks.api.intuit.com';
  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/json',
  };

  const whereClause = sinceIso ? ` WHERE MetaData.LastUpdatedTime >= '${sinceIso}'` : '';

  type QboCustomer = {
    Id?: string;
    DisplayName?: string;
    CompanyName?: string;
    PrimaryEmailAddr?: { Address?: string };
    PrimaryPhone?: { FreeFormNumber?: string };
    BillAddr?: { PostalCode?: string };
  };
  type QboInvoice = {
    Id?: string;
    DocNumber?: string;
    CustomerRef?: { value?: string; name?: string };
    TxnDate?: string;
    DueDate?: string;
    TotalAmt?: number;
    Balance?: number;
  };
  type QboPayment = {
    Id?: string;
    TxnDate?: string;
    TotalAmt?: number;
    PaymentRefNum?: string;
    Line?: Array<{ Amount?: number; LinkedTxn?: Array<{ TxnId?: string; TxnType?: string }> }>;
  };

  async function paginateQbo<T>(entity: 'Customer' | 'Invoice' | 'Payment'): Promise<T[]> {
    const all: T[] = [];
    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
      const startPos = page * QBO_PAGE_SIZE + 1;
      const sql = `SELECT * FROM ${entity}${whereClause} STARTPOSITION ${startPos} MAXRESULTS ${QBO_PAGE_SIZE}`;
      const url = `${baseHost}/v3/company/${encodeURIComponent(realmId!)}/query?query=${encodeURIComponent(sql)}`;
      const res = await fetcher(url, { headers });
      if (!res.ok) throw new Error(`QuickBooks ${entity} query failed (${res.status})`);
      const json = (await res.json()) as { QueryResponse?: Record<string, T[] | undefined> };
      const batch = json.QueryResponse?.[entity] ?? [];
      all.push(...batch);
      if (batch.length < QBO_PAGE_SIZE) break;
    }
    return all;
  }

  const [rawCustomers, rawInvoices, rawPayments] = await Promise.all([
    paginateQbo<QboCustomer>('Customer'),
    paginateQbo<QboInvoice>('Invoice'),
    paginateQbo<QboPayment>('Payment'),
  ]);

  const today = new Date().toISOString().slice(0, 10);

  const customers: ExternalCustomer[] = rawCustomers
    .filter((c) => c.Id && (c.CompanyName || c.DisplayName))
    .map((c) => ({
      external_id: c.Id!,
      name: (c.CompanyName || c.DisplayName)!.trim(),
      postcode: c.BillAddr?.PostalCode?.trim() ?? '',
      terms_days: 0, // Preserve native terms_days if already set (default 30 on initial insert)
      credit_limit_pence: 0,
      contact_person: c.DisplayName?.trim() || null,
      contact_email: c.PrimaryEmailAddr?.Address?.trim().toLowerCase() || null,
      contact_phone: c.PrimaryPhone?.FreeFormNumber?.trim() || null,
    }));

  const invoices: ExternalInvoice[] = rawInvoices
    .filter((i) => i.Id && i.CustomerRef?.value)
    .map((i) => {
      const amountPence = toPence(i.TotalAmt);
      const openBalancePence = toPence(i.Balance);
      const status: 'open' | 'partial' | 'paid' =
        openBalancePence === 0 ? 'paid' : openBalancePence < amountPence ? 'partial' : 'open';

      return {
        external_id: i.Id!,
        customer_external_id: i.CustomerRef!.value!,
        customer_name: i.CustomerRef!.name?.trim() || i.CustomerRef!.value!,
        invoice_number: i.DocNumber?.trim() || `QBO-${i.Id}`,
        invoice_date: normalizeIsoDate(i.TxnDate, today),
        due_date: normalizeIsoDate(i.DueDate, today),
        amount_pence: amountPence,
        open_balance_pence: openBalancePence,
        status,
      };
    });

  const payments: ExternalPayment[] = [];
  for (const p of rawPayments) {
    if (!p.Id) continue;
    for (const line of p.Line ?? []) {
      const linkedInv = line.LinkedTxn?.find((lt) => lt.TxnType === 'Invoice' && lt.TxnId);
      if (!linkedInv?.TxnId) continue;
      payments.push({
        external_id: `${p.Id}_${linkedInv.TxnId}`,
        invoice_external_id: linkedInv.TxnId,
        payment_date: normalizeIsoDate(p.TxnDate, today),
        amount_pence: toPence(line.Amount ?? p.TotalAmt),
        reference: p.PaymentRefNum?.trim() || null,
      });
    }
  }

  return { customers, invoices, payments };
}

async function pullSageData(
  env: Env,
  accessToken: string,
  sinceIso: string | null,
): Promise<{
  customers: ExternalCustomer[];
  invoices: ExternalInvoice[];
  payments: ExternalPayment[];
}> {
  const fetcher = getFetcher(env);
  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/json',
  };
  const sinceParam = sinceIso ? `&updated_or_created_since=${encodeURIComponent(sinceIso)}` : '';

  type SageContact = {
    id?: string;
    name?: string;
    email?: string;
    telephone?: string;
    credit_days?: number;
    credit_limit?: number;
    main_address?: { postal_code?: string };
  };
  type SageInvoice = {
    id?: string;
    invoice_number?: string;
    contact?: { id?: string; displayed_as?: string };
    date?: string;
    due_date?: string;
    total_amount?: number;
    outstanding_amount?: number;
    status?: { id?: string };
  };
  type SagePayment = {
    id?: string;
    date?: string;
    reference?: string;
    allocated_artefacts?: Array<{ artefact?: { id?: string }; amount?: number }>;
  };

  async function paginateSage<T>(baseUrl: string, label: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_SYNC_PAGES; page++) {
      const res = await fetcher(`${baseUrl}&page=${page}`, { headers });
      if (!res.ok) throw new Error(`Sage ${label} fetch failed (${res.status})`);
      const json = (await res.json()) as { $items?: T[]; $next?: string | null };
      const batch = json.$items ?? [];
      all.push(...batch);
      if (batch.length < SAGE_PAGE_SIZE || json.$next === null) break;
    }
    return all;
  }

  const [rawContacts, rawInvoices, rawPayments] = await Promise.all([
    paginateSage<SageContact>(
      `https://api.accounting.sage.com/v3.1/contacts?contact_type_id=CUSTOMER&items_per_page=${SAGE_PAGE_SIZE}${sinceParam}`,
      'Contacts',
    ),
    paginateSage<SageInvoice>(
      `https://api.accounting.sage.com/v3.1/sales_invoices?items_per_page=${SAGE_PAGE_SIZE}${sinceParam}`,
      'Sales Invoices',
    ),
    paginateSage<SagePayment>(
      `https://api.accounting.sage.com/v3.1/contact_payments?items_per_page=${SAGE_PAGE_SIZE}${sinceParam}`,
      'Payments',
    ),
  ]);

  const today = new Date().toISOString().slice(0, 10);

  const customers: ExternalCustomer[] = rawContacts
    .filter((c) => c.id && c.name)
    .map((c) => ({
      external_id: c.id!,
      name: c.name!.trim(),
      postcode: c.main_address?.postal_code?.trim() ?? '',
      terms_days: Number(c.credit_days ?? 0) || 0,
      credit_limit_pence: toPence(c.credit_limit),
      contact_person: c.name!.trim(),
      contact_email: c.email?.trim().toLowerCase() || null,
      contact_phone: c.telephone?.trim() || null,
    }));

  const invoices: ExternalInvoice[] = rawInvoices
    .filter((i) => i.id && i.contact?.id)
    .map((i) => {
      const amountPence = toPence(i.total_amount);
      const isVoid = i.status?.id === 'VOID';
      const openBalancePence = isVoid ? 0 : toPence(i.outstanding_amount);
      const status: 'open' | 'partial' | 'paid' | 'void' = isVoid
        ? 'void'
        : openBalancePence === 0
          ? 'paid'
          : openBalancePence < amountPence
            ? 'partial'
            : 'open';

      return {
        external_id: i.id!,
        customer_external_id: i.contact!.id!,
        customer_name: i.contact!.displayed_as?.trim() || i.contact!.id!,
        invoice_number: i.invoice_number?.trim() || `SAGE-${i.id!.slice(0, 8)}`,
        invoice_date: normalizeIsoDate(i.date, today),
        due_date: normalizeIsoDate(i.due_date, today),
        amount_pence: amountPence,
        open_balance_pence: openBalancePence,
        status,
      };
    });

  const payments: ExternalPayment[] = [];
  for (const p of rawPayments) {
    if (!p.id) continue;
    for (const alloc of p.allocated_artefacts ?? []) {
      if (!alloc.artefact?.id) continue;
      payments.push({
        external_id: `${p.id}_${alloc.artefact.id}`,
        invoice_external_id: alloc.artefact.id,
        payment_date: normalizeIsoDate(p.date, today),
        amount_pence: toPence(alloc.amount),
        reference: p.reference?.trim() || null,
      });
    }
  }

  return { customers, invoices, payments };
}

// ============================================================================
// CORE SYNC ENGINE: OAUTH REFRESH -> PULL -> IDEMPOTENT LEDGER UPSERT -> COMPILE
// ============================================================================

export async function syncAccountingConnection(
  env: Env,
  companyId: string,
  provider: AccountingProvider,
  trigger: 'manual' | 'cron' = 'manual',
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<AccountingSyncResult> {
  const db = drizzle(env.DB);
  const runId = randomId('acsync');
  const startedAt = new Date().toISOString();

  const [conn] = await db
    .select()
    .from(accountingConnections)
    .where(
      and(
        eq(accountingConnections.companyId, companyId),
        eq(accountingConnections.provider, provider),
      ),
    )
    .limit(1);

  if (!conn || conn.status === 'disconnected') {
    throw new Error(`No active ${provider} connection found for this company`);
  }

  await db.insert(accountingSyncRuns).values({
    id: runId,
    companyId,
    provider,
    trigger,
    status: 'running',
    customersSynced: 0,
    invoicesSynced: 0,
    paymentsSynced: 0,
    outcomesRecovered: 0,
    errorMessage: null,
    startedAt,
    finishedAt: null,
  });

  try {
    const encryptionKey = env.TOKEN_ENCRYPTION_KEY;
    if (!encryptionKey) {
      throw new Error('TOKEN_ENCRYPTION_KEY secret is required for accounting sync');
    }

    const nowPlusSkewIso = new Date(Date.now() + 60_000).toISOString();
    const needsRefresh = Boolean(conn.tokenExpiresAt && conn.tokenExpiresAt <= nowPlusSkewIso);
    let accessToken: string;

    if ((needsRefresh || !conn.encryptedAccessToken) && conn.encryptedRefreshToken) {
      accessToken = await refreshAccountingToken(env, companyId, provider, conn.encryptedRefreshToken);
    } else if (conn.encryptedAccessToken) {
      accessToken = await decryptSecret(conn.encryptedAccessToken, encryptionKey);
    } else {
      throw new Error(`${provider} connection is missing an access token`);
    }

    const pulled =
      provider === 'xero'
        ? await pullXeroData(env, accessToken, conn.tenantId, conn.lastSyncCursor)
        : provider === 'quickbooks'
          ? await pullQuickBooksData(env, accessToken, conn.tenantId, conn.lastSyncCursor)
          : await pullSageData(env, accessToken, conn.lastSyncCursor);

    const nowIso = new Date().toISOString();
    const customerIdMap = new Map<string, string>();
    const invoiceIdMap = new Map<string, { id: string; customerId: string; invoiceNumber: string }>();

    // 1. Resolve golden_id via identity_crosswalk & upsert customers + primary contact
    for (const c of pulled.customers) {
      const { goldenId: internalCustId } = await resolveGoldenCustomerId(env.DB, {
        companyId,
        sourceSystem: provider,
        sourceId: c.external_id,
        name: c.name,
        postcode: c.postcode,
        runId,
        nowIso,
      });
      customerIdMap.set(c.external_id, internalCustId);

      await env.DB.prepare(
        `INSERT INTO crm_customers
         (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, dispute_reason, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, CASE WHEN ?5 > 0 THEN ?5 ELSE 30 END, ?6, 0, 'HOUSE', ?7, 0, NULL, ?8, ?8)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           postcode = CASE WHEN excluded.postcode != '' THEN excluded.postcode ELSE crm_customers.postcode END,
           terms_days = CASE WHEN ?5 > 0 THEN ?5 ELSE crm_customers.terms_days END,
           credit_limit_pence = CASE WHEN excluded.credit_limit_pence > 0 THEN excluded.credit_limit_pence ELSE crm_customers.credit_limit_pence END,
           updated_at = excluded.updated_at`,
      )
        .bind(
          internalCustId,
          companyId,
          c.name,
          c.postcode,
          c.terms_days,
          c.credit_limit_pence,
          provider,
          nowIso,
        )
        .run();

      if (c.contact_email) {
        const contactId = `ct_${(await sha256Hex(`${companyId}:${provider}:ct:${c.external_id}:${c.contact_email}`)).slice(0, 24)}`;
        await env.DB.prepare(
          `INSERT OR IGNORE INTO crm_contacts
           (id, company_id, customer_id, person, email, phone, notes, is_primary, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)`,
        )
          .bind(
            contactId,
            companyId,
            internalCustId,
            c.contact_person ?? c.name,
            c.contact_email,
            c.contact_phone ?? null,
            `Synced from ${provider}`,
            nowIso,
          )
          .run();
      }
    }

    // 2. Upsert invoices and detect closed-loop £ recovery when open balance decreases
    let outcomesRecovered = 0;
    for (const inv of pulled.invoices) {
      let internalCustId = customerIdMap.get(inv.customer_external_id);
      if (!internalCustId) {
        const resolved = await resolveGoldenCustomerId(env.DB, {
          companyId,
          sourceSystem: provider,
          sourceId: inv.customer_external_id,
          name: inv.customer_name,
          postcode: '',
          runId,
          nowIso,
        });
        internalCustId = resolved.goldenId;
        customerIdMap.set(inv.customer_external_id, internalCustId);
        await env.DB.prepare(
          `INSERT OR IGNORE INTO crm_customers
           (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, dispute_reason, created_at, updated_at)
           VALUES (?1, ?2, ?3, '', 30, 0, 0, 'HOUSE', ?4, 0, NULL, ?5, ?5)`,
        )
          .bind(internalCustId, companyId, inv.customer_name, provider, nowIso)
          .run();
      }

      const internalInvId = `inv_${(await sha256Hex(`${companyId}:${provider}:inv:${inv.external_id}`)).slice(0, 24)}`;
      invoiceIdMap.set(inv.external_id, {
        id: internalInvId,
        customerId: internalCustId,
        invoiceNumber: inv.invoice_number,
      });

      const [existingInv] = await db
        .select()
        .from(crmInvoices)
        .where(and(eq(crmInvoices.companyId, companyId), eq(crmInvoices.id, internalInvId)))
        .limit(1);

      if (!existingInv) {
        await db.insert(crmInvoices).values({
          id: internalInvId,
          companyId,
          customerId: internalCustId,
          orderId: null,
          invoiceNumber: inv.invoice_number,
          invoiceDate: inv.invoice_date,
          dueDate: inv.due_date,
          amountPence: inv.amount_pence,
          openBalancePence: inv.open_balance_pence,
          status: inv.status,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      } else {
        const balanceReduced = Math.max(0, existingInv.openBalancePence - inv.open_balance_pence);
        await db
          .update(crmInvoices)
          .set({
            dueDate: inv.due_date,
            amountPence: inv.amount_pence,
            openBalancePence: inv.open_balance_pence,
            status: inv.status,
            updatedAt: nowIso,
          })
          .where(and(eq(crmInvoices.companyId, companyId), eq(crmInvoices.id, internalInvId)));

        if (balanceReduced > 0 && inv.status !== 'void') {
          const outcome = await resolveNativePaymentOutcome(env.DB, {
            companyId,
            invoiceId: internalInvId,
            invoiceNumber: inv.invoice_number,
            customerId: internalCustId,
            paymentId: `sync_${runId}_${inv.external_id}`,
            paymentDate: asOfDate,
            appliedPence: balanceReduced,
            newStatus: inv.status,
            nowIso,
          });
          if (outcome.recoveredActionId) {
            outcomesRecovered++;
          }
        }
      }
    }

    // 3. Upsert payments idempotently
    let paymentsInserted = 0;
    for (const pay of pulled.payments) {
      const invRef = invoiceIdMap.get(pay.invoice_external_id);
      if (!invRef) continue;
      const internalPayId = `pay_${(await sha256Hex(`${companyId}:${provider}:pay:${pay.external_id}`)).slice(0, 24)}`;
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO crm_payments
         (id, company_id, customer_id, invoice_id, payment_date, amount_pence, reference, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
        .bind(
          internalPayId,
          companyId,
          invRef.customerId,
          invRef.id,
          pay.payment_date,
          pay.amount_pence,
          pay.reference ?? `Synced from ${provider}`,
          nowIso,
        )
        .run();
      if (Number(res.meta?.changes ?? 0) === 1) {
        paymentsInserted++;
      }
    }

    // 4. Evaluate Data-Quality Circuit Breakers BEFORE compiling playbooks (SPEC 03)
    const dqGates = await runNativeDqGates(env.DB, {
      companyId,
      runId: `dq_${runId}`,
      sourceLabel: `accounting_${provider}`,
    });

    // Freeze action generation if any critical DQ gate tripped
    const compile = dqGates.passed
      ? await compileNativePlaybooks(env.DB, companyId, asOfDate)
      : undefined;

    const finishedAt = new Date().toISOString();
    await resolveAlerts(env.DB, companyId, 'accounting_sync_failed', {
      dedupePrefix: `sync_failed:${provider}:`,
      nowIso: finishedAt,
    });
    await db
      .update(accountingSyncRuns)
      .set({
        status: 'succeeded',
        customersSynced: pulled.customers.length,
        invoicesSynced: pulled.invoices.length,
        paymentsSynced: paymentsInserted,
        outcomesRecovered,
        errorMessage: dqGates.passed
          ? null
          : `DQ circuit breaker tripped: ${dqGates.failed_gates.join(', ')} (actions frozen)`,
        finishedAt,
      })
      .where(eq(accountingSyncRuns.id, runId));

    await db
      .update(accountingConnections)
      .set({
        status: 'connected',
        lastSyncAt: finishedAt,
        lastSyncCursor: startedAt,
        lastError: dqGates.passed
          ? null
          : `DQ circuit breaker tripped: ${dqGates.failed_gates.join(', ')}`,
        updatedAt: finishedAt,
      })
      .where(
        and(
          eq(accountingConnections.companyId, companyId),
          eq(accountingConnections.provider, provider),
        ),
      );

    return {
      run_id: runId,
      provider,
      status: 'succeeded',
      customers_synced: pulled.customers.length,
      invoices_synced: pulled.invoices.length,
      payments_synced: paymentsInserted,
      outcomes_recovered: outcomesRecovered,
      dq_gates: dqGates,
      compile,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const finishedAt = new Date().toISOString();

    await db
      .update(accountingSyncRuns)
      .set({
        status: 'failed',
        errorMessage: errMsg.slice(0, 500),
        finishedAt,
      })
      .where(eq(accountingSyncRuns.id, runId));

    await db
      .update(accountingConnections)
      .set({
        lastError: errMsg.slice(0, 500),
        updatedAt: finishedAt,
      })
      .where(
        and(
          eq(accountingConnections.companyId, companyId),
          eq(accountingConnections.provider, provider),
        ),
      );

    await raiseAlert(env.DB, {
      companyId,
      kind: 'accounting_sync_failed',
      severity: 'warning',
      dedupeKey: `sync_failed:${provider}:${utcDay(finishedAt)}`,
      title: `${provider} ${trigger} sync failed`,
      detail: `${errMsg.slice(0, 400)}. Ledger data from ${provider} is stale until the next successful sync; reconnect the integration in Settings if the error persists.`,
      resourceType: 'accounting_sync_run',
      resourceId: runId,
      nowIso: finishedAt,
    });

    return {
      run_id: runId,
      provider,
      status: 'failed',
      customers_synced: 0,
      invoices_synced: 0,
      payments_synced: 0,
      outcomes_recovered: 0,
      error_message: errMsg,
    };
  }
}

/**
 * Cron Trigger routine: pulls live accounting data across all connected, auto-sync-enabled tenants.
 */
export async function syncAllAccountingConnections(
  env: Env,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<{
  connections_checked: number;
  succeeded: number;
  failed: number;
  invoices_synced: number;
  outcomes_recovered: number;
}> {
  const db = drizzle(env.DB);
  const activeConns = await db
    .select({
      companyId: accountingConnections.companyId,
      provider: accountingConnections.provider,
    })
    .from(accountingConnections)
    .where(
      and(
        eq(accountingConnections.status, 'connected'),
        eq(accountingConnections.syncEnabled, true),
      ),
    );

  let succeeded = 0;
  let failed = 0;
  let invoicesSynced = 0;
  let outcomesRecovered = 0;

  for (const conn of activeConns) {
    const res = await syncAccountingConnection(env, conn.companyId, conn.provider, 'cron', asOfDate);
    if (res.status === 'succeeded') {
      succeeded++;
      invoicesSynced += res.invoices_synced;
      outcomesRecovered += res.outcomes_recovered;
    } else {
      failed++;
    }
  }

  return {
    connections_checked: activeConns.length,
    succeeded,
    failed,
    invoices_synced: invoicesSynced,
    outcomes_recovered: outcomesRecovered,
  };
}
