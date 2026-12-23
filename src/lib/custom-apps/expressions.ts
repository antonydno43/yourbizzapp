/**
 * Declarative expression AST for custom apps (Phase 2, Power Apps-style).
 *
 * Expressions are plain JSON stored in fields/config JSONB — never code.
 * There is no eval / Function anywhere: a validator allowlists every op
 * and reference, and the evaluator walks the tree. Anything unknown is
 * rejected at validation time and evaluates to false at runtime
 * (fail closed, e.g. a malformed visibleIf hides the field rather than
 * leaking it).
 *
 * Operands are `{ ref: "$field.status" }` / `{ ref: "$user.role" }` /
 * `{ ref: "$this.key" }` (the record being edited) or `{ value: … }`
 * literals (string | number | boolean | null).
 */

export type ExprValue = string | number | boolean | null;

export type Operand = { ref: string } | { value: ExprValue };

export type CompareOp =
  | "eq" | "neq" | "gt" | "lt" | "gte" | "lte" | "contains" | "startsWith";

export type Expr =
  | { op: CompareOp; left: Operand; right: Operand }
  | { op: "isBlank"; arg: Operand }
  | { op: "and" | "or"; args: Expr[] }
  | { op: "not"; arg: Expr };

export const EXPR_OPS = [
  "eq", "neq", "gt", "lt", "gte", "lte", "contains", "startsWith",
  "isBlank", "and", "or", "not",
] as const;

/** $user.* refs a plan may reference — identity keys stay out. */
export const USER_REFS = ["role", "id", "email"] as const;

const MAX_DEPTH = 10;
const MAX_ARGS = 20;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface ExprContext {
  /** Sibling field values of the record being shown/edited. */
  field?: Record<string, unknown>;
  /** The record itself (same shape; for rules about the whole record). */
  this?: Record<string, unknown>;
  user?: { role?: string; id?: string; email?: string };
}

/* ---------------- builders (so plan code never hand-writes JSON) ---------------- */

export const ref = (r: string): Operand => ({ ref: r });
export const lit = (value: ExprValue): Operand => ({ value });
export const fieldRef = (key: string): Operand => ({ ref: `$field.${key}` });
export const cmp = (op: CompareOp, left: Operand, right: Operand): Expr =>
  ({ op, left, right });
export const fieldEq = (key: string, value: ExprValue): Expr =>
  cmp("eq", fieldRef(key), lit(value));
export const and = (...args: Expr[]): Expr => ({ op: "and", args });
export const or = (...args: Expr[]): Expr => ({ op: "or", args });
export const not = (arg: Expr): Expr => ({ op: "not", arg });
export const isBlank = (arg: Operand): Expr => ({ op: "isBlank", arg });

/* ---------------- validation ---------------- */

function validateOperand(
  o: unknown, fieldKeys: string[] | undefined, errors: string[], where: string
): void {
  if (!o || typeof o !== "object" || Array.isArray(o)) {
    errors.push(`${where}: operand must be { ref } or { value }.`);
    return;
  }
  const keys = Object.keys(o as object);
  const hasRef = keys.includes("ref");
  const hasValue = keys.includes("value");
  if (hasRef === hasValue || keys.length !== 1) {
    errors.push(`${where}: operand must have exactly one of "ref" / "value".`);
    return;
  }
  if (hasValue) {
    const v = (o as { value: unknown }).value;
    if (v !== null && !["string", "number", "boolean"].includes(typeof v))
      errors.push(`${where}: literal must be string, number, boolean or null.`);
    else if (typeof v === "string" && v.length > 500)
      errors.push(`${where}: literal is too long (max 500 chars).`);
    else if (typeof v === "number" && !Number.isFinite(v))
      errors.push(`${where}: literal number must be finite.`);
    return;
  }
  const r = (o as { ref: unknown }).ref;
  if (typeof r !== "string") {
    errors.push(`${where}: ref must be a string.`);
    return;
  }
  const m = r.match(/^\$(field|user|this)\.([a-z][a-z0-9_]{0,49})$/);
  if (!m || FORBIDDEN_KEYS.has(m[2])) {
    errors.push(`${where}: unknown ref “${r}” (allowed: $field.<key>, $this.<key>, $user.role|id|email).`);
    return;
  }
  if (m[1] === "user" && !(USER_REFS as readonly string[]).includes(m[2]))
    errors.push(`${where}: unknown ref “${r}” (allowed $user refs: role, id, email).`);
  if ((m[1] === "field" || m[1] === "this") && fieldKeys && !fieldKeys.includes(m[2]))
    errors.push(`${where}: ref “${r}” is not a field of this entity.`);
}

/**
 * Validate an expression tree. Pass fieldKeys to also reject refs to
 * fields that do not exist on the entity. Returns human errors; empty
 * means the expression is safe to store and evaluate.
 */
export function validateExpression(
  expr: unknown, opts: { fieldKeys?: string[] } = {}
): string[] {
  const errors: string[] = [];
  const walk = (node: unknown, depth: number, where: string): void => {
    if (depth > MAX_DEPTH) {
      errors.push(`${where}: expression nested too deep (max ${MAX_DEPTH}).`);
      return;
    }
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      errors.push(`${where}: expression must be an object with an "op".`);
      return;
    }
    const n = node as Record<string, unknown>;
    const op = n.op;
    if (typeof op !== "string" || !(EXPR_OPS as readonly string[]).includes(op)) {
      errors.push(`${where}: unknown op “${String(op)}” (allowed: ${EXPR_OPS.join(", ")}).`);
      return;
    }
    if (op === "and" || op === "or") {
      if (!Array.isArray(n.args) || n.args.length === 0 || n.args.length > MAX_ARGS) {
        errors.push(`${where}: "${op}" needs 1–${MAX_ARGS} args.`);
        return;
      }
      n.args.forEach((a, i) => walk(a, depth + 1, `${where}.args[${i}]`));
    } else if (op === "not") {
      walk(n.arg, depth + 1, `${where}.arg`);
    } else if (op === "isBlank") {
      validateOperand(n.arg, opts.fieldKeys, errors, `${where}.arg`);
    } else {
      validateOperand(n.left, opts.fieldKeys, errors, `${where}.left`);
      validateOperand(n.right, opts.fieldKeys, errors, `${where}.right`);
    }
  };
  walk(expr, 0, "expression");
  return errors;
}

/* ---------------- evaluation ---------------- */

export function resolveRef(r: string, ctx: ExprContext): unknown {
  const m = r.match(/^\$(field|user|this)\.([a-z][a-z0-9_]{0,49})$/);
  if (!m || FORBIDDEN_KEYS.has(m[2])) return undefined;
  if (m[1] === "user") {
    if (!(USER_REFS as readonly string[]).includes(m[2])) return undefined;
    return ctx.user?.[m[2] as (typeof USER_REFS)[number]];
  }
  const bag = m[1] === "field" ? ctx.field : ctx.this;
  return bag && Object.prototype.hasOwnProperty.call(bag, m[2]) ? bag[m[2]] : undefined;
}

const operandValue = (o: Operand, ctx: ExprContext): unknown => {
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const keys = Object.keys(o);
  if (keys.length !== 1) return undefined;
  if ("ref" in o) return typeof o.ref === "string" ? resolveRef(o.ref, ctx) : undefined;
  const v = (o as { value: unknown }).value;
  return v === null || ["string", "number", "boolean"].includes(typeof v)
    ? v : undefined;
};

/** Structural validity mirror of validateExpression (no field list):
 *  evaluation must fail closed on ANY malformed node — notably
 *  {op:"not",arg:<garbage>} must not become !false === true and
 *  reveal a conditionally-hidden field. */
function isWellFormed(node: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH || !node || typeof node !== "object" ||
      Array.isArray(node)) return false;
  const n = node as Record<string, unknown>;
  if (typeof n.op !== "string" ||
      !(EXPR_OPS as readonly string[]).includes(n.op)) return false;
  if (n.op === "and" || n.op === "or")
    return Array.isArray(n.args) && n.args.length >= 1 &&
      n.args.length <= MAX_ARGS &&
      n.args.every((a) => isWellFormed(a, depth + 1));
  if (n.op === "not") return isWellFormed(n.arg, depth + 1);
  const operandOk = (o: unknown): boolean => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    const keys = Object.keys(o as object);
    if (keys.length !== 1) return false;
    if ("ref" in (o as object)) {
      const r = (o as { ref: unknown }).ref;
      if (typeof r !== "string") return false;
      const m = r.match(/^\$(field|user|this)\.([a-z][a-z0-9_]{0,49})$/);
      return !!m && !FORBIDDEN_KEYS.has(m[2]) &&
        (m[1] !== "user" || (USER_REFS as readonly string[]).includes(m[2]));
    }
    const v = (o as { value: unknown }).value;
    return v === null ||
      (["string", "number", "boolean"].includes(typeof v) &&
        (typeof v !== "string" || v.length <= 500) &&
        (typeof v !== "number" || Number.isFinite(v)));
  };
  if (n.op === "isBlank") return operandOk(n.arg);
  return operandOk(n.left) && operandOk(n.right);
}

const isBlankValue = (v: unknown): boolean =>
  v == null || (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

/** Numeric when both sides look numeric ("5" from a form equals 5). */
function asNumbers(a: unknown, b: unknown): [number, number] | null {
  const num = (v: unknown): number | null => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))
      return Number(v);
    return null;
  };
  const na = num(a);
  const nb = num(b);
  return na != null && nb != null ? [na, nb] : null;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (isBlankValue(a) || isBlankValue(b)) return isBlankValue(a) && isBlankValue(b);
  const nums = asNumbers(a, b);
  if (nums) return nums[0] === nums[1];
  if (typeof a === "boolean" || typeof b === "boolean")
    return String(a).toLowerCase() === String(b).toLowerCase();
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function compare(op: CompareOp, a: unknown, b: unknown): boolean {
  switch (op) {
    case "eq": return valuesEqual(a, b);
    case "neq": return !valuesEqual(a, b);
    case "contains": {
      if (Array.isArray(a))
        return a.some((item) => valuesEqual(item, b));
      if (a == null || b == null) return false;
      return String(a).toLowerCase().includes(String(b).toLowerCase());
    }
    case "startsWith":
      return a != null && b != null &&
        String(a).toLowerCase().startsWith(String(b).toLowerCase());
    default: {
      const nums = asNumbers(a, b);
      const [x, y] = nums ?? [String(a ?? ""), String(b ?? "")];
      if (op === "gt") return x > y;
      if (op === "lt") return x < y;
      if (op === "gte") return x >= y;
      return x <= y;
    }
  }
}

/**
 * Evaluate a (validated) expression. Malformed trees return false —
 * never throw, never guess true.
 */
export function evaluateExpression(expr: Expr, ctx: ExprContext): boolean {
  if (!isWellFormed(expr, 0)) return false;
  const walk = (node: unknown, depth: number): boolean => {
    if (depth > MAX_DEPTH || !node || typeof node !== "object") return false;
    const n = node as Record<string, unknown>;
    switch (n.op) {
      case "and":
        return Array.isArray(n.args) && n.args.length > 0 &&
          n.args.every((a) => walk(a, depth + 1));
      case "or":
        return Array.isArray(n.args) && n.args.some((a) => walk(a, depth + 1));
      case "not":
        return !walk(n.arg, depth + 1);
      case "isBlank":
        return isBlankValue(operandValue(n.arg as Operand, ctx));
      case "eq": case "neq": case "gt": case "lt":
      case "gte": case "lte": case "contains": case "startsWith":
        return compare(n.op, operandValue(n.left as Operand, ctx),
          operandValue(n.right as Operand, ctx));
      default:
        return false;
    }
  };
  return walk(expr, 0);
}

/* ---------------- computed-field formulas ---------------- */

/**
 * Arithmetic over sibling numeric fields: `quantity * unit_price`,
 * `(price - discount) * 1.18`. Hand-written recursive-descent parser —
 * identifiers, numbers, + - * /, parentheses, unary minus. Nothing else
 * tokenises, so there is no path to code execution.
 */
export type FormulaNode =
  | { kind: "num"; value: number }
  | { kind: "ref"; key: string }
  | { kind: "neg"; arg: FormulaNode }
  | { kind: "bin"; op: "+" | "-" | "*" | "/"; left: FormulaNode; right: FormulaNode };

export interface ParsedFormula { ast: FormulaNode; refs: string[] }

const MAX_FORMULA_LEN = 200;

export function parseFormula(formula: string): ParsedFormula | { error: string } {
  const src = String(formula ?? "").trim();
  if (!src) return { error: "Formula is empty." };
  if (src.length > MAX_FORMULA_LEN)
    return { error: `Formula is too long (max ${MAX_FORMULA_LEN} chars).` };

  type Tok =
    | { t: "num"; v: number } | { t: "ref"; v: string }
    | { t: "op"; v: string } | { t: "lparen" } | { t: "rparen" };
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if ("+-*/".includes(c)) { toks.push({ t: "op", v: c }); i++; continue; }
    if (c === "(") { toks.push({ t: "lparen" }); i++; continue; }
    if (c === ")") { toks.push({ t: "rparen" }); i++; continue; }
    const rest = src.slice(i);
    const num = rest.match(/^\d+(\.\d+)?/);
    if (num) {
      const v = Number(num[0]);
      if (!Number.isFinite(v) || Math.abs(v) > 1e15)
        return { error: "Formula number is too large." };
      toks.push({ t: "num", v }); i += num[0].length; continue;
    }
    const refM = rest.match(/^\$field\.([a-z][a-z0-9_]{0,49})/) ??
      rest.match(/^([a-z][a-z0-9_]{0,49})/);
    if (refM) {
      if (FORBIDDEN_KEYS.has(refM[1]))
        return { error: `Formula references forbidden key “${refM[1]}”.` };
      toks.push({ t: "ref", v: refM[1] });
      i += refM[0].length;
      continue;
    }
    return { error: `Formula has an unexpected character “${c}” (allowed: field keys, numbers, + - * / and parentheses).` };
  }

  let pos = 0;
  const peek = () => toks[pos];
  function parseExpr(depth: number): FormulaNode | { error: string } {
    if (depth > MAX_DEPTH) return { error: "Formula nested too deep." };
    let left = parseTerm(depth + 1);
    if ("error" in left) return left;
    while (peek()?.t === "op" && (peek() as { v: string }).v.match(/^[+-]$/)) {
      const op = (toks[pos++] as { v: "+" | "-" }).v;
      const right = parseTerm(depth + 1);
      if ("error" in right) return right;
      left = { kind: "bin", op, left, right };
    }
    return left;
  }
  function parseTerm(depth: number): FormulaNode | { error: string } {
    let left = parseFactor(depth + 1);
    if ("error" in left) return left;
    while (peek()?.t === "op" && (peek() as { v: string }).v.match(/^[*/]$/)) {
      const op = (toks[pos++] as { v: "*" | "/" }).v;
      const right = parseFactor(depth + 1);
      if ("error" in right) return right;
      left = { kind: "bin", op, left, right };
    }
    return left;
  }
  function parseFactor(depth: number): FormulaNode | { error: string } {
    if (depth > MAX_DEPTH) return { error: "Formula nested too deep." };
    const tok = toks[pos++];
    if (!tok) return { error: "Formula ends unexpectedly." };
    if (tok.t === "num") return { kind: "num", value: tok.v };
    if (tok.t === "ref") return { kind: "ref", key: tok.v };
    if (tok.t === "op" && tok.v === "-") {
      const arg = parseFactor(depth + 1);
      return "error" in arg ? arg : { kind: "neg", arg };
    }
    if (tok.t === "lparen") {
      const inner = parseExpr(depth + 1);
      if ("error" in inner) return inner;
      if (toks[pos++]?.t !== "rparen") return { error: "Formula is missing a closing “)”." };
      return inner;
    }
    return { error: "Formula has an unexpected token." };
  }

  const ast = parseExpr(0);
  if ("error" in ast) return ast;
  if (pos !== toks.length) return { error: "Formula has trailing content after a complete expression." };
  const refs: string[] = [];
  const collect = (n: FormulaNode): void => {
    if (n.kind === "ref" && !refs.includes(n.key)) refs.push(n.key);
    if (n.kind === "neg") collect(n.arg);
    if (n.kind === "bin") { collect(n.left); collect(n.right); }
  };
  collect(ast);
  return { ast, refs };
}

/**
 * Validate a formula against the entity's fields: every ref must exist
 * and be numeric (number/currency/computed). Self-reference is checked
 * by the caller, which knows the field's own key.
 */
export function validateFormula(
  formula: string,
  fields: { key: string; type: string }[]
): string[] {
  const parsed = parseFormula(formula);
  if ("error" in parsed) return [parsed.error];
  const errors: string[] = [];
  for (const key of parsed.refs) {
    const f = fields.find((x) => x.key === key);
    if (!f) errors.push(`Formula references unknown field “${key}”.`);
    else if (!["number", "currency", "computed"].includes(f.type))
      errors.push(`Formula field “${key}” is ${f.type}, not numeric.`);
  }
  return errors;
}

/**
 * Evaluate a formula over record values. Missing/non-numeric inputs and
 * division by zero yield null (shown blank), never NaN/Infinity.
 */
export function evaluateFormula(
  formula: string | ParsedFormula, values: Record<string, unknown>
): number | null {
  const parsed = typeof formula === "string" ? parseFormula(formula) : formula;
  if ("error" in parsed) return null;
  const walk = (n: FormulaNode): number | null => {
    switch (n.kind) {
      case "num": return n.value;
      case "ref": {
        const v = values[n.key];
        const num = typeof v === "number" ? v
          : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        return Number.isFinite(num) ? num : null;
      }
      case "neg": {
        const a = walk(n.arg);
        return a == null ? null : -a;
      }
      case "bin": {
        const l = walk(n.left);
        const r = walk(n.right);
        if (l == null || r == null) return null;
        if (n.op === "+") return l + r;
        if (n.op === "-") return l - r;
        if (n.op === "*") return l * r;
        return r === 0 ? null : l / r;
      }
    }
  };
  const result = walk(parsed.ast);
  return result != null && Number.isFinite(result)
    ? Math.round(result * 100) / 100 : null;
}
