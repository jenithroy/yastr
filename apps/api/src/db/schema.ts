import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

// ============================================================================
// APP ZONE (OLTP transactional state — non-rebuildable, backed up)
// ============================================================================

export const companies = sqliteTable('companies', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  r2Prefix: text('r2_prefix').notNull(),
  dailyEmailLimit: integer('daily_email_limit').notNull().default(50),
  dqConfigJson: text('dq_config_json'),
  autopilotPaused: integer('autopilot_paused', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    name: text('name').notNull(),
    role: text('role', {
      enum: ['owner', 'credit_control', 'sales_rep', 'admin'],
    }).notNull(),
    repCode: text('rep_code'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_users_company').on(table.companyId)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(), // SHA-256 hash of opaque session token
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_sessions_user').on(table.userId)],
);

export const identityCrosswalk = sqliteTable(
  'identity_crosswalk',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    sourceSystem: text('source_system').notNull(),
    entityType: text('entity_type').notNull(), // e.g. 'customer', 'product'
    sourceId: text('source_id').notNull(),
    goldenId: text('golden_id').notNull(), // Immutable once minted
    matchKey: text('match_key').notNull(),
    firstSeenRunId: text('first_seen_run_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.companyId, table.sourceSystem, table.entityType, table.sourceId],
    }),
    index('idx_crosswalk_match').on(table.companyId, table.entityType, table.matchKey),
    index('idx_crosswalk_golden').on(table.companyId, table.goldenId),
  ],
);

export const identityRedirects = sqliteTable(
  'identity_redirects',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    fromGoldenId: text('from_golden_id').notNull(),
    toGoldenId: text('to_golden_id').notNull(),
    reason: text('reason').notNull(),
    mergedBy: text('merged_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_redirects_from').on(table.companyId, table.fromGoldenId),
  ],
);

export const actions = sqliteTable(
  'actions',
  {
    id: text('id').primaryKey(), // Deterministic SHA-256 hash
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    playbook: text('playbook', {
      enum: [
        'overdue_invoices',
        'dormant_accounts',
        'credit_limit_breach',
        'stockout_risk',
        'margin_erosion',
      ],
    }).notNull(),
    actionType: text('action_type', { enum: ['send_email'] }).notNull(),
    subjectType: text('subject_type').notNull().default('customer'),
    subjectId: text('subject_id').notNull(), // golden customer_id
    subjectName: text('subject_name').notNull(),
    repCode: text('rep_code').notNull(),
    title: text('title').notNull(),
    impactPence: integer('impact_pence').notNull(),
    urgency: text('urgency', { enum: ['high', 'medium', 'low'] }).notNull(),
    status: text('status', {
      enum: ['open', 'approved', 'scheduled', 'done', 'dismissed', 'resolved'],
    }).notNull(),
    evidenceJson: text('evidence_json').notNull(),
    draftJson: text('draft_json').notNull(),
    scheduledFor: text('scheduled_for'),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    runId: text('run_id').notNull(),
    ruleVersion: integer('rule_version'),
    dqRunId: text('dq_run_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_actions_company_status').on(table.companyId, table.status),
    index('idx_actions_company_rep').on(table.companyId, table.repCode),
    index('idx_actions_subject').on(table.companyId, table.subjectId),
  ],
);

export const actionDecisions = sqliteTable(
  'action_decisions',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    actionId: text('action_id')
      .notNull()
      .references(() => actions.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    decision: text('decision', {
      enum: ['approve', 'dismiss', 'schedule'],
    }).notNull(),
    editedDraftJson: text('edited_draft_json'),
    editDeltaJson: text('edit_delta_json'),
    note: text('note'),
    emailMessageId: text('email_message_id'),
    deliveryMode: text('delivery_mode', { enum: ['dry_run', 'graph', 'gmail'] }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_decisions_action').on(table.companyId, table.actionId),
    index('idx_decisions_created').on(table.companyId, table.createdAt),
  ],
);

export const actionOutcomes = sqliteTable(
  'action_outcomes',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    actionId: text('action_id')
      .notNull()
      .references(() => actions.id),
    outcomeType: text('outcome_type', {
      enum: ['invoice_paid', 'customer_reordered'],
    }).notNull(),
    recoveredPence: integer('recovered_pence').notNull(),
    evidenceJson: text('evidence_json').notNull(),
    detectedRunId: text('detected_run_id').notNull(),
    detectedAt: text('detected_at').notNull(),
  },
  (table) => [index('idx_outcomes_action').on(table.companyId, table.actionId)],
);

export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    objectType: text('object_type').notNull(),
    objectId: text('object_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_notes_object').on(table.companyId, table.objectType, table.objectId)],
);

// ============================================================================
// META ZONE (Pipeline runs, data checks, transform versions, append-only audit)
// ============================================================================

export const pipelineRuns = sqliteTable(
  'pipeline_runs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    status: text('status', {
      enum: ['running', 'failed_checks', 'failed', 'succeeded'],
    }).notNull(),
    transformVersion: text('transform_version').notNull(),
    rawPrefix: text('raw_prefix').notNull(),
    ontPrefix: text('ont_prefix'),
    rowCountsJson: text('row_counts_json'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    errorMessage: text('error_message'),
  },
  (table) => [index('idx_runs_company_started').on(table.companyId, table.startedAt)],
);

export const dataChecks = sqliteTable(
  'data_checks',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    runId: text('run_id')
      .notNull()
      .references(() => pipelineRuns.id),
    checkName: text('check_name').notNull(),
    passed: integer('passed', { mode: 'boolean' }).notNull(),
    actualValue: text('actual_value').notNull(),
    threshold: text('threshold').notNull(),
    detailsJson: text('details_json'),
    checkedAt: text('checked_at').notNull(),
  },
  (table) => [index('idx_checks_run').on(table.companyId, table.runId)],
);

export const transformVersions = sqliteTable('transform_versions', {
  version: text('version').primaryKey(),
  gitSha: text('git_sha').notNull(),
  sqlHash: text('sql_hash').notNull(),
  appliedAt: text('applied_at').notNull(),
});

/**
 * Append-only audit log. Never update or delete rows in this table.
 */
export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id').notNull(),
    userId: text('user_id'),
    role: text('role'),
    eventType: text('event_type').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    metadataJson: text('metadata_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_audit_company_created').on(table.companyId, table.createdAt),
    index('idx_audit_event_type').on(table.companyId, table.eventType),
  ],
);

/**
 * Optional Free-Tier OLAP read-cache snapshot populated by native DuckDB batch runs
 * when Cloudflare Containers are not attached. Enforces company_id and rep_code filtering in SQL.
 */
export const ontObjectSnapshots = sqliteTable(
  'ont_object_snapshots',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    runId: text('run_id')
      .notNull()
      .references(() => pipelineRuns.id),
    objectType: text('object_type').notNull(),
    objectId: text('object_id').notNull(),
    repCode: text('rep_code'),
    searchText: text('search_text').notNull().default(''),
    summaryJson: text('summary_json').notNull(),
    profileJson: text('profile_json'),
  },
  (table) => [
    primaryKey({
      columns: [table.companyId, table.runId, table.objectType, table.objectId],
    }),
    index('idx_ont_snap_lookup').on(table.companyId, table.runId, table.objectType, table.repCode),
  ],
);

/**
 * Public waitlist signups collected from the landing page.
 */
export const waitlistSignups = sqliteTable(
  'waitlist_signups',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    source: text('source').notNull().default('landing'),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_waitlist_created').on(table.createdAt)],
);

/**
 * Fixed-window rate limit counters for public endpoints (/auth/login, /waitlist).
 */
export const rateLimits = sqliteTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    resetAt: integer('reset_at').notNull(),
  },
  (table) => [index('idx_rate_limits_reset').on(table.resetAt)],
);

// ============================================================================
// NATIVE CRM & LEDGER ZONE (source_system = 'yastr' + overlays on synced ERP IDs)
// ============================================================================

export const crmCustomers = sqliteTable(
  'crm_customers',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    name: text('name').notNull(),
    postcode: text('postcode').notNull().default(''),
    termsDays: integer('terms_days').notNull().default(30),
    creditLimitPence: integer('credit_limit_pence').notNull().default(0),
    maxDiscount: integer('max_discount').notNull().default(0),
    repCode: text('rep_code').notNull().default('HOUSE'),
    sourceSystem: text('source_system').notNull().default('yastr'),
    disputePaused: integer('dispute_paused', { mode: 'boolean' }).notNull().default(false),
    disputeReason: text('dispute_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_crm_customers_company_rep').on(table.companyId, table.repCode)],
);

export const crmContacts = sqliteTable(
  'crm_contacts',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id').notNull(),
    person: text('person').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    notes: text('notes'),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_crm_contacts_customer').on(table.companyId, table.customerId)],
);

export const crmOrders = sqliteTable(
  'crm_orders',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id').notNull(),
    orderNumber: text('order_number').notNull(),
    orderDate: text('order_date').notNull(),
    totalPence: integer('total_pence').notNull(),
    status: text('status', { enum: ['draft', 'confirmed', 'fulfilled', 'cancelled'] })
      .notNull()
      .default('confirmed'),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_crm_orders_customer').on(table.companyId, table.customerId, table.orderDate)],
);

export const crmInvoices = sqliteTable(
  'crm_invoices',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id').notNull(),
    orderId: text('order_id'),
    invoiceNumber: text('invoice_number').notNull(),
    invoiceDate: text('invoice_date').notNull(),
    dueDate: text('due_date').notNull(),
    amountPence: integer('amount_pence').notNull(),
    openBalancePence: integer('open_balance_pence').notNull(),
    status: text('status', { enum: ['open', 'partial', 'paid', 'void'] })
      .notNull()
      .default('open'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_crm_invoices_customer').on(table.companyId, table.customerId, table.dueDate)],
);

export const crmPayments = sqliteTable(
  'crm_payments',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id').notNull(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => crmInvoices.id),
    paymentDate: text('payment_date').notNull(),
    amountPence: integer('amount_pence').notNull(),
    reference: text('reference'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_crm_payments_invoice').on(table.companyId, table.invoiceId)],
);

export const crmTasks = sqliteTable(
  'crm_tasks',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id'),
    customerName: text('customer_name'),
    assignedRepCode: text('assigned_rep_code').notNull().default('HOUSE'),
    title: text('title').notNull(),
    dueDate: text('due_date'),
    status: text('status', { enum: ['open', 'done'] }).notNull().default('open'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [index('idx_crm_tasks_company_status').on(table.companyId, table.status, table.assignedRepCode)],
);

export const playbookRules = sqliteTable(
  'playbook_rules',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    playbook: text('playbook', {
      enum: [
        'overdue_invoices',
        'dormant_accounts',
        'credit_limit_breach',
        'stockout_risk',
        'margin_erosion',
      ],
    }).notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    configJson: text('config_json').notNull(),
    subjectTemplate: text('subject_template').notNull(),
    bodyTemplate: text('body_template').notNull(),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: text('updated_at').notNull(),
    version: integer('version').notNull().default(1),
    autonomyTier: integer('autonomy_tier').notNull().default(1),
    maxAutoImpactPence: integer('max_auto_impact_pence').notNull().default(100_000),
    maxAutoDaily: integer('max_auto_daily').notNull().default(10),
  },
  (table) => [
    primaryKey({
      columns: [table.companyId, table.playbook],
    }),
  ],
);

export const ruleVersions = sqliteTable(
  'rule_versions',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    playbook: text('playbook', {
      enum: [
        'overdue_invoices',
        'dormant_accounts',
        'credit_limit_breach',
        'stockout_risk',
        'margin_erosion',
      ],
    }).notNull(),
    version: integer('version').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    configJson: text('config_json').notNull(),
    subjectTemplate: text('subject_template').notNull(),
    bodyTemplate: text('body_template').notNull(),
    changeSource: text('change_source', {
      enum: ['manual_edit', 'rule_pr_promoted', 'rollback'],
    })
      .notNull()
      .default('manual_edit'),
    prId: text('pr_id'),
    autonomyTier: integer('autonomy_tier').notNull().default(1),
    maxAutoImpactPence: integer('max_auto_impact_pence').notNull().default(100_000),
    maxAutoDaily: integer('max_auto_daily').notNull().default(10),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_rule_versions_company_playbook_ver').on(table.companyId, table.playbook, table.version),
  ],
);

export const rulePullRequests = sqliteTable(
  'rule_pull_requests',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    playbook: text('playbook', {
      enum: [
        'overdue_invoices',
        'dormant_accounts',
        'credit_limit_breach',
        'stockout_risk',
        'margin_erosion',
      ],
    }).notNull(),
    baseVersion: integer('base_version').notNull(),
    proposedVersion: integer('proposed_version').notNull(),
    status: text('status', {
      enum: ['open', 'promoted', 'rejected', 'superseded'],
    })
      .notNull()
      .default('open'),
    title: text('title').notNull(),
    rationale: text('rationale').notNull(),
    diffJson: text('diff_json').notNull(),
    proposedConfigJson: text('proposed_config_json').notNull(),
    proposedSubjectTemplate: text('proposed_subject_template'),
    proposedBodyTemplate: text('proposed_body_template'),
    evidenceJson: text('evidence_json').notNull(),
    createdAt: text('created_at').notNull(),
    decidedBy: text('decided_by').references(() => users.id),
    decidedAt: text('decided_at'),
    decisionNote: text('decision_note'),
  },
  (table) => [
    index('idx_rule_prs_company_status').on(table.companyId, table.status, table.createdAt),
  ],
);

export const invitations = sqliteTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    email: text('email').notNull(),
    role: text('role', {
      enum: ['owner', 'credit_control', 'sales_rep', 'admin'],
    }).notNull(),
    repCode: text('rep_code'),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => users.id),
    expiresAt: text('expires_at').notNull(),
    acceptedAt: text('accepted_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_invitations_company_email').on(table.companyId, table.email),
    index('idx_invitations_expires').on(table.expiresAt),
  ],
);

export const passwordResetTokens = sqliteTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_password_resets_user').on(table.userId),
    index('idx_password_resets_expires').on(table.expiresAt),
  ],
);

export const emailConnections = sqliteTable('email_connections', {
  companyId: text('company_id')
    .primaryKey()
    .references(() => companies.id),
  provider: text('provider', { enum: ['dry_run', 'graph', 'gmail'] })
    .notNull()
    .default('dry_run'),
  fromEmail: text('from_email'),
  accountLabel: text('account_label'),
  encryptedAccessToken: text('encrypted_access_token'),
  encryptedRefreshToken: text('encrypted_refresh_token'),
  tokenExpiresAt: text('token_expires_at'),
  status: text('status', { enum: ['connected', 'error', 'disconnected'] })
    .notNull()
    .default('connected'),
  lastError: text('last_error'),
  updatedBy: text('updated_by').references(() => users.id),
  updatedAt: text('updated_at').notNull(),
});

export const emailDeliveries = sqliteTable(
  'email_deliveries',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    actionId: text('action_id').references(() => actions.id),
    decisionId: text('decision_id'),
    provider: text('provider', { enum: ['dry_run', 'graph', 'gmail'] }).notNull(),
    recipient: text('recipient').notNull(),
    status: text('status', { enum: ['sent', 'failed', 'rate_limited'] }).notNull(),
    providerMessageId: text('provider_message_id'),
    errorMessage: text('error_message'),
    attemptNumber: integer('attempt_number').notNull().default(1),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_email_deliveries_company_created').on(table.companyId, table.createdAt),
    index('idx_email_deliveries_action').on(table.companyId, table.actionId),
  ],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopesJson: text('scopes_json').notNull(),
    actingRole: text('acting_role', {
      enum: ['owner', 'credit_control', 'sales_rep'],
    }),
    actingRepCode: text('acting_rep_code'),
    lastUsedAt: text('last_used_at'),
    revokedAt: text('revoked_at'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_api_keys_company_revoked').on(table.companyId, table.revokedAt)],
);

export const accountingConnections = sqliteTable(
  'accounting_connections',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    provider: text('provider', { enum: ['xero', 'quickbooks', 'sage'] }).notNull(),
    tenantId: text('tenant_id'),
    tenantName: text('tenant_name'),
    encryptedAccessToken: text('encrypted_access_token'),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    tokenExpiresAt: text('token_expires_at'),
    status: text('status', { enum: ['connected', 'error', 'disconnected'] })
      .notNull()
      .default('connected'),
    syncEnabled: integer('sync_enabled', { mode: 'boolean' }).notNull().default(true),
    lastSyncAt: text('last_sync_at'),
    lastSyncCursor: text('last_sync_cursor'),
    lastError: text('last_error'),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.provider] }),
    index('idx_accounting_conn_sync').on(table.status, table.syncEnabled),
  ],
);

export const accountingSyncRuns = sqliteTable(
  'accounting_sync_runs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    provider: text('provider', { enum: ['xero', 'quickbooks', 'sage'] }).notNull(),
    trigger: text('trigger', { enum: ['manual', 'cron'] }).notNull().default('manual'),
    status: text('status', { enum: ['running', 'succeeded', 'failed'] }).notNull(),
    customersSynced: integer('customers_synced').notNull().default(0),
    invoicesSynced: integer('invoices_synced').notNull().default(0),
    paymentsSynced: integer('payments_synced').notNull().default(0),
    outcomesRecovered: integer('outcomes_recovered').notNull().default(0),
    errorMessage: text('error_message'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [index('idx_accounting_runs_company').on(table.companyId, table.startedAt)],
);

// ============================================================================
// OPERATIONS ZONE (Phase B2.2: DQ overrides & owner alerts)
// ============================================================================

export const dqOverrides = sqliteTable(
  'dq_overrides',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    runId: text('run_id')
      .notNull()
      .references(() => pipelineRuns.id),
    acceptedJson: text('accepted_json').notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    clearedAt: text('cleared_at'),
    clearedReason: text('cleared_reason'),
  },
  (table) => [
    index('idx_dq_overrides_company').on(table.companyId, table.createdAt),
    index('idx_dq_overrides_run').on(table.companyId, table.runId),
  ],
);

export const alerts = sqliteTable(
  'alerts',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    kind: text('kind', {
      enum: ['dq_breaker_tripped', 'scheduled_action_exhausted', 'accounting_sync_failed'],
    }).notNull(),
    severity: text('severity', { enum: ['critical', 'warning'] }).notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    status: text('status', { enum: ['open', 'acknowledged', 'resolved'] }).notNull().default('open'),
    occurrences: integer('occurrences').notNull().default(1),
    emailStatus: text('email_status', { enum: ['pending', 'sent', 'skipped', 'failed'] })
      .notNull()
      .default('pending'),
    emailError: text('email_error'),
    emailedAt: text('emailed_at'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    acknowledgedBy: text('acknowledged_by').references(() => users.id),
    acknowledgedAt: text('acknowledged_at'),
    resolvedAt: text('resolved_at'),
  },
  (table) => [
    index('idx_alerts_company_status').on(table.companyId, table.status, table.lastSeenAt),
  ],
);

// Phase B3: point-in-time customer metrics (daily + weekly backfill rebuilt from the dated ledger)
export const customerMetricSnapshots = sqliteTable(
  'customer_metric_snapshots',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    customerId: text('customer_id').notNull(),
    snapshotDate: text('snapshot_date').notNull(),
    source: text('source', { enum: ['daily', 'backfill'] }).notNull().default('daily'),
    repCode: text('rep_code').notNull().default('HOUSE'),
    revenue12mPence: integer('revenue_12m_pence').notNull().default(0),
    creditUsedPence: integer('credit_used_pence').notNull().default(0),
    overdueBalancePence: integer('overdue_balance_pence').notNull().default(0),
    openInvoices: integer('open_invoices').notNull().default(0),
    overdueInvoices: integer('overdue_invoices').notNull().default(0),
    daysLateAvg: real('days_late_avg'),
    lateSample: integer('late_sample').notNull().default(0),
    daysLateRecent: real('days_late_recent'),
    recentSample: integer('recent_sample').notNull().default(0),
    daysLateBaseline: real('days_late_baseline'),
    baselineSample: integer('baseline_sample').notNull().default(0),
    orderGapMedian: real('order_gap_median'),
    daysSinceLastOrder: integer('days_since_last_order'),
    paymentDrift: integer('payment_drift', { mode: 'boolean' }).notNull().default(false),
    computedAt: text('computed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.customerId, table.snapshotDate] }),
    index('idx_customer_metric_snapshots_date').on(table.companyId, table.snapshotDate),
  ],
);

// Phase B4: Native CRM Suppliers & Products for stockout_risk and margin_erosion playbooks
export const crmSuppliers = sqliteTable(
  'crm_suppliers',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    leadTimeDays: integer('lead_time_days').notNull().default(7),
    sourceSystem: text('source_system').notNull().default('yastr'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_crm_suppliers_company_code').on(table.companyId, table.code)],
);

export const crmProducts = sqliteTable(
  'crm_products',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    sku: text('sku').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull().default(''),
    sellPricePence: integer('sell_price_pence').notNull(),
    costPence: integer('cost_pence').notNull(),
    stockQty: integer('stock_qty').notNull().default(0),
    reorderPoint: integer('reorder_point').notNull().default(10),
    supplierId: text('supplier_id').references(() => crmSuppliers.id),
    sourceSystem: text('source_system').notNull().default('yastr'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_crm_products_company_sku').on(table.companyId, table.sku),
    index('idx_crm_products_company_supplier').on(table.companyId, table.supplierId),
  ],
);

// Ontology Property-Graph Layer: explicit typed links between ontology objects
export const ontologyLinks = sqliteTable(
  'ontology_links',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    fromType: text('from_type').notNull(),
    fromId: text('from_id').notNull(),
    linkType: text('link_type').notNull(),
    toType: text('to_type').notNull(),
    toId: text('to_id').notNull(),
    metadataJson: text('metadata_json'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_ontology_links_from').on(table.companyId, table.fromType, table.fromId),
    index('idx_ontology_links_to').on(table.companyId, table.toType, table.toId),
  ],
);

// Pillar 2: Extensible Company Ontology Schema (Custom Typed Properties)
export const ontologyPropertyDefs = sqliteTable(
  'ontology_property_defs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    objectType: text('object_type', { enum: ['customer', 'product', 'supplier'] }).notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    valueType: text('value_type', {
      enum: ['string', 'number', 'boolean', 'enum', 'date'],
    }).notNull(),
    enumOptionsJson: text('enum_options_json'),
    hiddenRolesJson: text('hidden_roles_json').notNull().default('[]'),
    description: text('description'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_ont_prop_defs_company_type').on(table.companyId, table.objectType),
  ],
);

export const ontologyPropertyValues = sqliteTable(
  'ontology_property_values',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    objectType: text('object_type', { enum: ['customer', 'product', 'supplier'] }).notNull(),
    objectId: text('object_id').notNull(),
    propertyKey: text('property_key').notNull(),
    valueJson: text('value_json').notNull(),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.companyId, table.objectType, table.objectId, table.propertyKey],
    }),
    index('idx_ont_prop_vals_entity').on(table.companyId, table.objectType, table.objectId),
  ],
);

// Pillar 5: Company-Defined Derived Functions (Safe Deterministic Formulas)
export const ontologyDerivedFunctions = sqliteTable(
  'ontology_derived_functions',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    objectType: text('object_type', { enum: ['customer', 'product', 'supplier'] }).notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    expression: text('expression').notNull(),
    outputUnit: text('output_unit', {
      enum: ['number', 'gbp', 'pct', 'days', 'ratio'],
    })
      .notNull()
      .default('number'),
    hiddenRolesJson: text('hidden_roles_json').notNull().default('[]'),
    description: text('description'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_ont_derived_fn_company_type').on(table.companyId, table.objectType),
  ],
);

// Pillar 6: Declarative Custom Playbook Triggers (Business-as-Code)
export const ontologyTriggers = sqliteTable(
  'ontology_triggers',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    name: text('name').notNull(),
    objectType: text('object_type', { enum: ['customer', 'product', 'supplier'] }).notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    conditionsJson: text('conditions_json').notNull(),
    effectType: text('effect_type', {
      enum: ['create_task', 'set_dispute_pause', 'set_custom_property'],
    }).notNull(),
    effectConfigJson: text('effect_config_json').notNull(),
    cooldownDays: integer('cooldown_days'),
    lastRunAt: text('last_run_at'),
    lastMatchedCount: integer('last_matched_count').notNull().default(0),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_ont_triggers_company').on(table.companyId, table.objectType)],
);

export const ontologyTriggerRuns = sqliteTable(
  'ontology_trigger_runs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id),
    triggerId: text('trigger_id')
      .notNull()
      .references(() => ontologyTriggers.id),
    objectType: text('object_type').notNull(),
    objectId: text('object_id').notNull(),
    objectLabel: text('object_label').notNull(),
    effectType: text('effect_type').notNull(),
    effectResultJson: text('effect_result_json').notNull(),
    executedAt: text('executed_at').notNull(),
  },
  (table) => [index('idx_ont_trigger_runs_trigger').on(table.companyId, table.triggerId)],
);
