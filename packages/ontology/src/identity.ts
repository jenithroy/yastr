/**
 * Shared identity rules for the golden-record crosswalk (SPEC 03).
 *
 * Both the DuckDB engine and the Worker API MUST resolve customers with these functions so the
 * same real-world customer arriving through any path (ERP snapshot, Xero/QuickBooks/Sage, CSV,
 * manual entry) converges on one immutable golden_id.
 */

export const GOLDEN_CUSTOMER_PREFIX = 'cust_';
const GOLDEN_ID_HEX_LENGTH = 24;

/**
 * Canonical company-name normalization: lowercase, strip UK legal suffixes, collapse punctuation.
 * NOTE: changing this alters every match_key minted from now on. Existing crosswalk rows keep
 * resolving through their exact (source_system, source_id) mapping, but cross-system matching
 * against them relies on keys built by this function.
 */
export function normalizeEntityName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(limited|ltd|plc|inc|llp|co\.?|company)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizePostcode(postcode: string | null | undefined): string {
  return (postcode ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '').trim();
}

/** Deterministic cross-system match key: `<normalized name>|<normalized postcode>`. */
export function buildCustomerMatchKey(name: string, postcode: string | null | undefined): string {
  const n = normalizeEntityName(name);
  const p = normalizePostcode(postcode);
  return p ? `${n}|${p}` : n;
}

async function sha256HexAsync(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Mints the golden_id for a customer that has never been seen before.
 *
 * - Seeded from the match key, so two source systems that first see the same customer
 *   independently still mint the identical golden_id.
 * - Falls back to the source identity when the record has no usable name.
 * - Callers MUST look up existing crosswalk rows first and follow identity_redirects on the result.
 */
export async function mintGoldenCustomerId(
  companyId: string,
  matchKey: string,
  fallback: { sourceSystem: string; sourceId: string },
): Promise<string> {
  const seed = matchKey.replace(/\|/g, '').trim()
    ? `${companyId}|customer|mk|${matchKey}`
    : `${companyId}|customer|src|${fallback.sourceSystem}|${fallback.sourceId}`;
  return `${GOLDEN_CUSTOMER_PREFIX}${(await sha256HexAsync(seed)).slice(0, GOLDEN_ID_HEX_LENGTH)}`;
}

// ============================================================================
// Fuzzy duplicate detection (advisory only — a human confirms every merge)
// ============================================================================

const NAME_ABBREVIATIONS: Record<string, string> = {
  bldrs: 'builders',
  bldr: 'builder',
  bros: 'brothers',
  svcs: 'services',
  svc: 'service',
  intl: 'international',
  mfg: 'manufacturing',
  dist: 'distribution',
  distrib: 'distribution',
  eng: 'engineering',
  engg: 'engineering',
  mgmt: 'management',
  assoc: 'associates',
  supp: 'supplies',
};

const NAME_STOPWORDS = new Set(['the', 'and', 'of', 'uk', 'gb']);

export function tokenizeEntityName(name: string): string[] {
  return normalizeEntityName(name)
    .split(' ')
    .filter(Boolean)
    .map((t) => NAME_ABBREVIATIONS[t] ?? t)
    .filter((t) => !NAME_STOPWORDS.has(t));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[b.length]!;
}

function similarityRatio(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 1 : 1 - levenshtein(a, b) / maxLen;
}

function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // Abbreviation by prefix, e.g. "eng" ~ "engineering" (min 3 chars to avoid noise)
  if (short.length >= 3 && long.startsWith(short)) return true;
  // Typos in longer tokens, e.g. "catering" ~ "caterng"
  return short.length >= 4 && similarityRatio(a, b) >= 0.8;
}

/** 0..1 similarity between two company names (token Dice with fuzzy token matching). */
export function entityNameSimilarity(nameA: string, nameB: string): number {
  const ta = tokenizeEntityName(nameA);
  const tb = tokenizeEntityName(nameB);
  if (ta.length === 0 || tb.length === 0) return 0;

  const used = new Set<number>();
  let matched = 0;
  for (const tokA of ta) {
    const idx = tb.findIndex((tokB, j) => !used.has(j) && tokensMatch(tokA, tokB));
    if (idx >= 0) {
      used.add(idx);
      matched++;
    }
  }
  const dice = (2 * matched) / (ta.length + tb.length);

  // Spacing differences ("oak wood" vs "oakwood"); only trusted when near-identical
  const compact = similarityRatio(ta.join(''), tb.join(''));
  return Math.max(dice, compact >= 0.9 ? compact : 0);
}

/** UK outward code ("SL1 1AA" -> "sl1"); falls back to the whole normalized postcode. */
function outwardCode(normalizedPostcode: string): string {
  return normalizedPostcode.length > 4 ? normalizedPostcode.slice(0, -3) : normalizedPostcode;
}

export interface DuplicateCandidateInput {
  id: string;
  name: string;
  postcode: string;
  source_system: string;
  created_at?: string;
}

export interface DuplicateCandidatePair {
  match_key: string;
  score: number;
  reasons: string[];
  /** [canonical target suggestion (oldest), duplicate] */
  customers: [DuplicateCandidateInput, DuplicateCandidateInput];
}

export function scoreDuplicatePair(
  a: Pick<DuplicateCandidateInput, 'name' | 'postcode'>,
  b: Pick<DuplicateCandidateInput, 'name' | 'postcode'>,
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const exactName = normalizeEntityName(a.name) === normalizeEntityName(b.name);
  let score = exactName ? 1 : entityNameSimilarity(a.name, b.name);
  reasons.push(exactName ? 'same normalized name' : `name similarity ${Math.round(score * 100)}%`);

  const pa = normalizePostcode(a.postcode);
  const pb = normalizePostcode(b.postcode);
  if (pa && pb) {
    if (pa === pb) {
      score += 0.15;
      reasons.push('same postcode');
    } else if (outwardCode(pa) === outwardCode(pb)) {
      score += 0.05;
      reasons.push('same postcode district');
    } else {
      score -= 0.15;
      reasons.push('different postcodes (possible branch)');
    }
  }

  return { score: Math.max(0, Math.min(1, Math.round(score * 1000) / 1000)), reasons };
}

/**
 * Finds likely duplicate customers. Uses blocking (shared token prefix or postcode) so it stays
 * well below O(n^2) for realistic ledgers, then scores each candidate pair.
 */
export function findDuplicateCandidates(
  customers: DuplicateCandidateInput[],
  options: { minScore?: number; limit?: number } = {},
): DuplicateCandidatePair[] {
  const minScore = options.minScore ?? 0.75;
  const limit = options.limit ?? 50;
  const MAX_BLOCK = 250;

  const blocks = new Map<string, number[]>();
  const addToBlock = (key: string, idx: number) => {
    const list = blocks.get(key) ?? [];
    list.push(idx);
    blocks.set(key, list);
  };

  customers.forEach((cust, idx) => {
    for (const tok of new Set(tokenizeEntityName(cust.name))) {
      addToBlock(`t:${tok.slice(0, 3)}`, idx);
    }
    const pc = normalizePostcode(cust.postcode);
    if (pc) addToBlock(`p:${pc}`, idx);
  });

  const seen = new Set<string>();
  const pairs: DuplicateCandidatePair[] = [];
  for (const members of blocks.values()) {
    if (members.length < 2 || members.length > MAX_BLOCK) continue;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = customers[members[i]!]!;
        const b = customers[members[j]!]!;
        const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);

        const { score, reasons } = scoreDuplicatePair(a, b);
        if (score < minScore) continue;

        const aFirst = (a.created_at ?? a.id) <= (b.created_at ?? b.id);
        const ordered: [DuplicateCandidateInput, DuplicateCandidateInput] = aFirst ? [a, b] : [b, a];
        pairs.push({
          match_key: buildCustomerMatchKey(ordered[0].name, ordered[0].postcode),
          score,
          reasons,
          customers: ordered,
        });
      }
    }
  }

  pairs.sort((x, y) => y.score - x.score || x.match_key.localeCompare(y.match_key));
  return pairs.slice(0, limit);
}
