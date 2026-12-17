import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../lib/crypto.js';

export interface SeedUserSpec {
  id: string;
  companyId: string;
  email: string;
  password: string;
  saltHex: string;
  name: string;
  role: 'owner' | 'credit_control' | 'sales_rep' | 'admin';
  repCode: string | null;
}

export const SEED_COMPANIES = [
  {
    id: 'comp_thames',
    name: 'Thames Valley Supplies Ltd',
    r2Prefix: 'comp_thames',
    dailyEmailLimit: 50,
  },
  {
    id: 'comp_north',
    name: 'Northern Hardware Ltd',
    r2Prefix: 'comp_north',
    dailyEmailLimit: 50,
  },
] as const;

export const SEED_USERS: readonly SeedUserSpec[] = [
  {
    id: 'usr_thames_owner',
    companyId: 'comp_thames',
    email: 'owner@thames.test',
    password: 'yastr-dev-password',
    saltHex: '11111111111111111111111111111111',
    name: 'Claire Bennett (Owner)',
    role: 'owner',
    repCode: null,
  },
  {
    id: 'usr_thames_credit',
    companyId: 'comp_thames',
    email: 'credit@thames.test',
    password: 'yastr-dev-password',
    saltHex: '22222222222222222222222222222222',
    name: 'Martin Shaw (Credit Control)',
    role: 'credit_control',
    repCode: null,
  },
  {
    id: 'usr_thames_alice',
    companyId: 'comp_thames',
    email: 'alice@thames.test',
    password: 'yastr-dev-password',
    saltHex: '33333333333333333333333333333333',
    name: 'Alice Patel (Sales Rep)',
    role: 'sales_rep',
    repCode: 'REP_A',
  },
  {
    id: 'usr_thames_bob',
    companyId: 'comp_thames',
    email: 'bob@thames.test',
    password: 'yastr-dev-password',
    saltHex: '44444444444444444444444444444444',
    name: 'Bob Turner (Sales Rep)',
    role: 'sales_rep',
    repCode: 'REP_B',
  },
  {
    id: 'usr_thames_admin',
    companyId: 'comp_thames',
    email: 'admin@thames.test',
    password: 'yastr-dev-password',
    saltHex: '55555555555555555555555555555555',
    name: 'Samira Khan (Admin)',
    role: 'admin',
    repCode: null,
  },
  {
    id: 'usr_north_owner',
    companyId: 'comp_north',
    email: 'owner@north.test',
    password: 'yastr-dev-password',
    saltHex: '66666666666666666666666666666666',
    name: 'Gareth Reid (Owner)',
    role: 'owner',
    repCode: null,
  },
];

function sqlEscape(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function generateSeedSql(): Promise<string> {
  const now = '2026-12-16T00:00:00.000Z';
  const lines: string[] = [
    '-- Generated local seed data for yastr MVP (idempotent)',
  ];

  for (const company of SEED_COMPANIES) {
    lines.push(
      `INSERT OR IGNORE INTO companies (id, name, r2_prefix, daily_email_limit, created_at) VALUES (${sqlEscape(company.id)}, ${sqlEscape(company.name)}, ${sqlEscape(company.r2Prefix)}, ${company.dailyEmailLimit}, ${sqlEscape(now)});`,
    );
  }

  for (const user of SEED_USERS) {
    const hash = await hashPassword(user.password, user.saltHex);
    const repSql = user.repCode ? sqlEscape(user.repCode) : 'NULL';
    lines.push(
      `INSERT OR IGNORE INTO users (id, company_id, email, password_hash, name, role, rep_code, active, created_at) VALUES (${sqlEscape(user.id)}, ${sqlEscape(user.companyId)}, ${sqlEscape(user.email)}, ${sqlEscape(hash)}, ${sqlEscape(user.name)}, ${sqlEscape(user.role)}, ${repSql}, 1, ${sqlEscape(now)});`,
    );
  }

  lines.push(
    `INSERT OR IGNORE INTO transform_versions (version, git_sha, sql_hash, applied_at) VALUES ('0.1.0', 'local-dev', 'initial', ${sqlEscape(now)});`,
  );

  return `${lines.join('\n')}\n`;
}

// Run when invoked directly via `node --import tsx src/db/seed.ts`
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const sql = await generateSeedSql();
  const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../.tmp-sql');
  mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, 'seed.local.sql');
  writeFileSync(outPath, sql, 'utf8');
  console.log(`Wrote local seed SQL to ${outPath}`);
}
