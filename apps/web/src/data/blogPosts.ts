export type BlogCategory = 'Research' | 'Ontology' | 'Playbooks' | 'Engineering';

export type ArtworkPattern = 'ontology' | 'diff' | 'curve' | 'blueprint';

export type ArticleBlock =
  | { type: 'p'; text: string }
  | { type: 'h2'; id: string; text: string }
  | { type: 'callout'; label: string; text: string }
  | { type: 'code'; filename: string; code: string }
  | { type: 'list'; items: string[] };

export interface BlogPost {
  slug: string;
  code: string;
  category: BlogCategory;
  title: string;
  summary: string;
  date: string;
  readTime: string;
  author: string;
  featured?: boolean;
  artwork: ArtworkPattern;
  blocks: ArticleBlock[];
}

export const BLOG_CATEGORIES: readonly ('All' | BlogCategory)[] = [
  'All',
  'Research',
  'Ontology',
  'Playbooks',
  'Engineering',
];

export const BLOG_POSTS: readonly BlogPost[] = [
  {
    slug: 'turning-businesses-into-deterministic-code',
    code: '01',
    category: 'Research',
    title: 'Turning Businesses into Deterministic Code',
    summary:
      'Why real operations need a compiled ontology and typed state transitions rather than passive BI dashboards or unconstrained agent loops.',
    date: '18 DEC 2026',
    readTime: '5 MIN',
    author: 'yastr research',
    featured: true,
    artwork: 'ontology',
    blocks: [
      {
        type: 'p',
        text: 'Most mid-market companies already have their operational truth scattered across five places: an ERP ledger, a CRM, CSV supplier exports, a shared inbox, and three people who remember which customer always pays fourteen days late.',
      },
      {
        type: 'p',
        text: 'Traditional BI stops at charts—someone still has to inspect a table, cross-check an invoice, decide who owns the follow-up, and write the email. Unconstrained AI agents swing too far the other way: they hallucinate customer state, leak margin numbers to the wrong role, or fire duplicate messages when a job retries.',
      },
      {
        type: 'h2',
        id: 'compiled-ontology',
        text: '01 // Compile Raw Chaos into Typed Business Objects',
      },
      {
        type: 'p',
        text: 'yastr treats company operations the same way a compiler treats source files. Raw ERP and operational snapshots enter an isolated ingestion stage, pass deterministic data-quality gates, and resolve into a relational Business Ontology: Customer, Account, Contact, Order, Invoice, Payment, and Rep.',
      },
      {
        type: 'code',
        filename: 'ontology/customer.ts',
        code: `Customer {
  golden_id: "cust_01J9..."   // immutable crosswalk ID
  rep_code: "REP_A"           // row-level RBAC boundary
  terms_days: 30
  metrics: {
    revenue_12m_pence: 14820000
    days_late_avg: 9.4
    order_gap_median: 14
  }
}`,
      },
      {
        type: 'h2',
        id: 'governed-actions',
        text: '02 // Deterministic Playbooks, Human-Governed Execution',
      },
      {
        type: 'p',
        text: 'Instead of generating ad-hoc actions from raw prompts, versioned playbooks evaluate the ontology on every sync and emit deterministic, idempotent actions ranked by £ impact. Each action carries traceable source evidence, an editable draft, and strict role-based field visibility.',
      },
      {
        type: 'callout',
        label: 'CORE PRINCIPLE',
        text: 'A sales rep sees dormant account reactivation drafts for their own territory with margin and credit limits stripped at the API boundary. Credit control sees overdue invoices. Only the owner approves across playbooks.',
      },
      {
        type: 'h2',
        id: 'closed-loop',
        text: '03 // Verified Outcomes Close the Loop',
      },
      {
        type: 'p',
        text: 'Sending an email is not an outcome. On every subsequent sync, yastr checks whether an overdue invoice actually cleared or a dormant customer placed a reorder, attributing verified £ recovered back to the originating action and rule version.',
      },
    ],
  },
  {
    slug: 'self-improving-ops-graphs',
    code: '02',
    category: 'Playbooks',
    title: 'Self-Improving Ops Graphs Without Silent Mutation',
    summary:
      'How yastr turns human approvals, draft edits, and £-recovery outcomes into auditable rule pull requests (v1.4 → v1.5).',
    date: '14 DEC 2026',
    readTime: '4 MIN',
    author: 'yastr engineering',
    artwork: 'diff',
    blocks: [
      {
        type: 'p',
        text: 'No finance director wants software that silently rewrites how it chases customers or alters credit thresholds overnight. "Self-improving" only works in commercial operations if every rule change is testable, diffable, and reversible.',
      },
      {
        type: 'h2',
        id: 'edit-telemetry',
        text: '01 // Every Human Edit Is a Signal',
      },
      {
        type: 'p',
        text: 'When an operator edits a drafted follow-up, schedules an action for Friday instead of Tuesday, or dismisses an alert with a reason, yastr stores the exact delta alongside the eventual payment outcome.',
      },
      {
        type: 'code',
        filename: 'rules/overdue_invoices.diff',
        code: `  playbook: "overdue_invoices"
- version: "v1.4"
+ version: "v1.5"
- chase_after_days_overdue: 7
+ chase_after_days_overdue: 10
+ attach_statement_summary: true
  // Backtest (n=42 invoices): -3.2 days median time-to-pay`,
      },
      {
        type: 'h2',
        id: 'rule-prs',
        text: '02 // Rule Pull Requests Instead of Black Boxes',
      },
      {
        type: 'p',
        text: 'Rather than mutating parameters in place, the telemetry engine proposes a versioned rule release. Owners review the exact diff, see the historical £-acceleration evidence, and promote v1.5 with one-click rollback.',
      },
    ],
  },
  {
    slug: 'why-entity-resolution-comes-first',
    code: '03',
    category: 'Ontology',
    title: 'Why Entity Resolution & Crosswalks Come Before Automation',
    summary:
      'Minting immutable golden IDs across messy ERPs and spreadsheets so autonomous workflows never double-chase or lose audit lineage.',
    date: '09 DEC 2026',
    readTime: '6 MIN',
    author: 'yastr systems',
    artwork: 'blueprint',
    blocks: [
      {
        type: 'p',
        text: 'A single wholesale buyer often appears as three different records: "Oakwood Builders Ltd" in Sage, "OAKWOOD-01" in an older invoicing sheet, and a personal email in a rep’s CRM notes. Automate on top of unresolved IDs and you send embarrassing duplicate chases.',
      },
      {
        type: 'h2',
        id: 'golden-ids',
        text: '01 // Immutable Golden IDs and Redirects',
      },
      {
        type: 'p',
        text: 'yastr maintains an append-safe identity crosswalk mapping `(company_id, source_system, entity_type, source_id)` to a minted `golden_id`. Once minted, a golden ID never shifts silently across nightly runs; manual merges write an explicit redirect record so historical outcomes remain traceable.',
      },
      {
        type: 'list',
        items: [
          'Normalized name + postcode + VAT/account keys resolve deterministic matches first.',
          'Data-quality circuit breakers halt playbook generation if orphan invoices or row-count drops exceed thresholds.',
          'Every derived metric and email draft carries source lineage back to the exact raw file and row.',
        ],
      },
      {
        type: 'callout',
        label: 'INVARIANT',
        text: 'If upstream data quality checks fail, yastr marks the pipeline run degraded and freezes new action generation rather than acting on corrupt ERP exports.',
      },
    ],
  },
  {
    slug: 'compiling-100k-rows-at-the-edge',
    code: '04',
    category: 'Engineering',
    title: 'Splitting OLTP Governance from DuckDB OLAP Transforms',
    summary:
      'Inside yastr’s edge architecture: Cloudflare Workers and D1 for transactional RBAC state, paired with versioned DuckDB Parquet pipelines.',
    date: '03 DEC 2026',
    readTime: '5 MIN',
    author: 'yastr engineering',
    artwork: 'curve',
    blocks: [
      {
        type: 'p',
        text: 'Operational systems fail when analytics queries and transactional state fight over the same database. Calculating 12-month rolling gross margin and median order intervals across tens of thousands of invoice lines belongs in a columnar engine; recording approvals and audit events belongs in an ACID store.',
      },
      {
        type: 'h2',
        id: 'two-zones',
        text: '01 // Two Clean Storage Zones',
      },
      {
        type: 'list',
        items: [
          'OLAP Zone (DuckDB + Parquet): Reproducible SQL transforms keyed by transform_version and run_id.',
          'OLTP Zone (Cloudflare D1): Sessions, identity crosswalks, actions, human decisions, verified outcomes, and append-only audit logs.',
        ],
      },
      {
        type: 'code',
        filename: 'architecture/pipeline.txt',
        code: `ERP Snapshot -> Raw Parquet -> DQ Checks -> Crosswalk -> Ontology Parquet
                                                             |
                                                             v
D1 Audit + Approvals <-- Action Inbox <-- Playbook Compiler -+`,
      },
      {
        type: 'p',
        text: 'Because every pipeline run is parameterized by `as_of_date` and produces deterministic action hashes, re-running a snapshot is completely idempotent—preserving human approvals, dismissals, and recovery history.',
      },
    ],
  },
];

export function getPostBySlug(slug: string): BlogPost | undefined {
  return BLOG_POSTS.find((p) => p.slug === slug);
}

export interface ResearchSpecItem {
  code: string;
  tag: string;
  title: string;
  href: string;
}

export const RESEARCH_SPECS: readonly ResearchSpecItem[] = [
  {
    code: 'SPEC 01',
    tag: 'SCHEMA v2.4',
    title: 'Compiled Business Ontology Objects',
    href: '/blog/turning-businesses-into-deterministic-code#compiled-ontology',
  },
  {
    code: 'SPEC 02',
    tag: 'RULES v1.5',
    title: 'Diffable Rule Pull Requests & Rollbacks',
    href: '/blog/self-improving-ops-graphs#rule-prs',
  },
  {
    code: 'SPEC 03',
    tag: 'INVARIANT',
    title: 'Immutable Golden IDs & DQ Circuit Breakers',
    href: '/blog/why-entity-resolution-comes-first#golden-ids',
  },
  {
    code: 'SPEC 04',
    tag: 'ARCHITECTURE',
    title: 'DuckDB OLAP vs. Cloudflare D1 OLTP Split',
    href: '/blog/compiling-100k-rows-at-the-edge#two-zones',
  },
];
