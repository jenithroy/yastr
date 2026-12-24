/**
 * Deterministic, zero-eval arithmetic formula parser & evaluator for
 * Company-Defined Ontology Derived Functions.
 *
 * Supported syntax:
 *   - Numeric literals: 100, 0.25, 42.5
 *   - Built-in field refs: sell_price_gbp, cost_gbp, credit_limit_gbp, stock_qty, ...
 *   - Custom property refs: custom.<key> (e.g. custom.rebate_bps)
 *   - Binary operators: +, -, *, / (standard precedence + parentheses)
 *   - Unary negation: -x
 *   - Safe deterministic functions: min(a, b), max(a, b), abs(x), round(x, decimals?), clamp(x, lo, hi), coalesce(a, b)
 *
 * Safety invariants:
 *   - Zero eval() / new Function()
 *   - Max expression length 300 chars, max AST nesting depth 20
 *   - Division by zero or missing variables returns null (never NaN or Infinity)
 *   - Static AST dependency extraction powers automatic RBAC leak prevention
 */

export type DerivedOutputUnit = 'number' | 'gbp' | 'pct' | 'days' | 'ratio';

export type FormulaAstNode =
  | { kind: 'number'; value: number }
  | { kind: 'ident'; name: string }
  | { kind: 'unary'; op: '-'; operand: FormulaAstNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: FormulaAstNode; right: FormulaAstNode }
  | { kind: 'call'; fn: AllowedFormulaFn; args: FormulaAstNode[] };

export type AllowedFormulaFn = 'min' | 'max' | 'abs' | 'round' | 'clamp' | 'coalesce';

const ALLOWED_FNS = new Set<AllowedFormulaFn>([
  'min',
  'max',
  'abs',
  'round',
  'clamp',
  'coalesce',
]);

const FN_ARITY: Record<AllowedFormulaFn, { min: number; max: number }> = {
  min: { min: 2, max: 8 },
  max: { min: 2, max: 8 },
  abs: { min: 1, max: 1 },
  round: { min: 1, max: 2 },
  clamp: { min: 3, max: 3 },
  coalesce: { min: 2, max: 4 },
};

const MAX_EXPR_LENGTH = 300;
const MAX_DEPTH = 20;

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }
  | { type: 'eof' };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < input.length && /[0-9]/.test(input[i + 1]!))) {
      let start = i;
      let sawDot = false;
      while (i < input.length) {
        const c = input[i]!;
        if (c === '.') {
          if (sawDot) throw new Error(`Invalid number literal near position ${i}`);
          sawDot = true;
          i += 1;
        } else if (/[0-9]/.test(c)) {
          i += 1;
        } else {
          break;
        }
      }
      const num = Number(input.slice(start, i));
      if (!Number.isFinite(num)) throw new Error(`Invalid number literal "${input.slice(start, i)}"`);
      tokens.push({ type: 'number', value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_.]/.test(input[i]!)) {
        i += 1;
      }
      const ident = input.slice(start, i);
      if (ident.startsWith('.') || ident.endsWith('.') || ident.includes('..')) {
        throw new Error(`Invalid identifier "${ident}"`);
      }
      tokens.push({ type: 'ident', value: ident });
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i}`);
  }

  tokens.push({ type: 'eof' });
  return tokens;
}

export interface FormulaDependencies {
  builtInFields: string[];
  customKeys: string[];
}

export type ParseFormulaResult =
  | { ok: true; ast: FormulaAstNode; dependencies: FormulaDependencies }
  | { ok: false; error: string };

export function parseFormula(expression: string): ParseFormulaResult {
  const trimmed = expression.trim();
  if (!trimmed) {
    return { ok: false, error: 'Formula expression cannot be empty' };
  }
  if (trimmed.length > MAX_EXPR_LENGTH) {
    return { ok: false, error: `Formula exceeds maximum length of ${MAX_EXPR_LENGTH} characters` };
  }

  let tokens: Token[];
  try {
    tokens = tokenize(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Tokenization error' };
  }

  let pos = 0;
  const peek = () => tokens[pos]!;
  const consume = () => tokens[pos++]!;

  function parseExpression(depth: number): FormulaAstNode {
    if (depth > MAX_DEPTH) throw new Error('Formula nesting exceeds maximum depth');
    let left = parseTerm(depth + 1);
    while (peek().type === 'op' && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { type: 'op'; value: '+' | '-' }).value;
      const right = parseTerm(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  function parseTerm(depth: number): FormulaAstNode {
    if (depth > MAX_DEPTH) throw new Error('Formula nesting exceeds maximum depth');
    let left = parseUnary(depth + 1);
    while (peek().type === 'op' && (peek() as { value: string }).value.match(/^[*/]$/)) {
      const op = (consume() as { type: 'op'; value: '*' | '/' }).value;
      const right = parseUnary(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  function parseUnary(depth: number): FormulaAstNode {
    if (depth > MAX_DEPTH) throw new Error('Formula nesting exceeds maximum depth');
    const tok = peek();
    if (tok.type === 'op' && tok.value === '-') {
      consume();
      return { kind: 'unary', op: '-', operand: parseUnary(depth + 1) };
    }
    if (tok.type === 'op' && tok.value === '+') {
      consume();
      return parseUnary(depth + 1);
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth: number): FormulaAstNode {
    if (depth > MAX_DEPTH) throw new Error('Formula nesting exceeds maximum depth');
    const tok = peek();
    if (tok.type === 'number') {
      consume();
      return { kind: 'number', value: tok.value };
    }
    if (tok.type === 'lparen') {
      consume();
      const expr = parseExpression(depth + 1);
      if (peek().type !== 'rparen') throw new Error('Missing closing parenthesis ")"');
      consume();
      return expr;
    }
    if (tok.type === 'ident') {
      consume();
      // Function call?
      if (peek().type === 'lparen') {
        const fnName = tok.value.toLowerCase() as AllowedFormulaFn;
        if (!ALLOWED_FNS.has(fnName)) {
          throw new Error(
            `Unknown function "${tok.value}". Allowed: ${[...ALLOWED_FNS].join(', ')}`,
          );
        }
        consume(); // '('
        const args: FormulaAstNode[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseExpression(depth + 1));
          while (peek().type === 'comma') {
            consume();
            args.push(parseExpression(depth + 1));
          }
        }
        if (peek().type !== 'rparen') {
          throw new Error(`Missing closing parenthesis for function ${fnName}()`);
        }
        consume();
        const arity = FN_ARITY[fnName];
        if (args.length < arity.min || args.length > arity.max) {
          throw new Error(
            `Function ${fnName}() expects ${arity.min === arity.max ? arity.min : `${arity.min}..${arity.max}`} arguments, got ${args.length}`,
          );
        }
        return { kind: 'call', fn: fnName, args };
      }

      // Field reference validation
      if (tok.value.includes('.')) {
        if (!/^custom\.[a-z][a-z0-9_]{1,40}$/.test(tok.value)) {
          throw new Error(`Invalid field reference "${tok.value}"; dotted references must be custom.<key>`);
        }
      } else if (!/^[a-z][a-z0-9_]{1,48}$/.test(tok.value)) {
        throw new Error(`Invalid field identifier "${tok.value}"`);
      }
      return { kind: 'ident', name: tok.value };
    }

    throw new Error(`Unexpected token in formula expression`);
  }

  try {
    const ast = parseExpression(0);
    if (peek().type !== 'eof') {
      return { ok: false, error: 'Unexpected trailing tokens in formula expression' };
    }
    const dependencies = extractFormulaDependencies(ast);
    return { ok: true, ast, dependencies };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Formula syntax error' };
  }
}

export function extractFormulaDependencies(ast: FormulaAstNode): FormulaDependencies {
  const builtIn = new Set<string>();
  const custom = new Set<string>();

  function walk(node: FormulaAstNode) {
    if (node.kind === 'ident') {
      if (node.name.startsWith('custom.')) {
        custom.add(node.name.slice('custom.'.length));
      } else {
        builtIn.add(node.name);
      }
    } else if (node.kind === 'unary') {
      walk(node.operand);
    } else if (node.kind === 'binary') {
      walk(node.left);
      walk(node.right);
    } else if (node.kind === 'call') {
      for (const a of node.args) walk(a);
    }
  }

  walk(ast);
  return {
    builtInFields: [...builtIn].sort(),
    customKeys: [...custom].sort(),
  };
}

export function evaluateFormula(
  ast: FormulaAstNode,
  scope: Record<string, number | boolean | null | undefined>,
): number | null {
  function evalNode(node: FormulaAstNode): number | null {
    if (node.kind === 'number') return node.value;
    if (node.kind === 'ident') {
      const v = scope[node.name];
      if (v === null || v === undefined) return null;
      if (typeof v === 'boolean') return v ? 1 : 0;
      return Number.isFinite(v) ? v : null;
    }
    if (node.kind === 'unary') {
      const inner = evalNode(node.operand);
      return inner === null ? null : -inner;
    }
    if (node.kind === 'binary') {
      const l = evalNode(node.left);
      const r = evalNode(node.right);
      if (l === null || r === null) return null;
      let res: number;
      if (node.op === '+') res = l + r;
      else if (node.op === '-') res = l - r;
      else if (node.op === '*') res = l * r;
      else {
        if (r === 0) return null;
        res = l / r;
      }
      return Number.isFinite(res) ? res : null;
    }

    // call
    if (node.fn === 'coalesce') {
      for (const arg of node.args) {
        const val = evalNode(arg);
        if (val !== null) return val;
      }
      return null;
    }

    const vals = node.args.map(evalNode);
    if (vals.some((v) => v === null)) return null;
    const nums = vals as number[];

    if (node.fn === 'min') return Math.min(...nums);
    if (node.fn === 'max') return Math.max(...nums);
    if (node.fn === 'abs') return Math.abs(nums[0]!);
    if (node.fn === 'clamp') return Math.min(nums[2]!, Math.max(nums[1]!, nums[0]!));
    // round(x, decimals?)
    const decimals = nums.length >= 2 ? Math.max(0, Math.min(6, Math.trunc(nums[1]!))) : 0;
    const factor = 10 ** decimals;
    return Math.round(nums[0]! * factor) / factor;
  }

  const out = evalNode(ast);
  if (out === null || !Number.isFinite(out)) return null;
  return Math.round(out * 10_000) / 10_000;
}

export function formatDerivedValue(value: number | null, unit: DerivedOutputUnit): string {
  if (value === null) return '—';
  if (unit === 'gbp') {
    const sign = value < 0 ? '-' : '';
    return `${sign}£${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (unit === 'pct') return `${Number(value.toFixed(1))}%`;
  if (unit === 'days') return `${Number(value.toFixed(1))}d`;
  if (unit === 'ratio') return `${Number(value.toFixed(2))}x`;
  return String(Number(value.toFixed(2)));
}
