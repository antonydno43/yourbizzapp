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
  | "eq" | "neq" | "gt" | "lt" | "gte" | "lte" | "contains" | "startsWith" | "endsWith";

export type Expr =
  | { op: CompareOp; left: Operand; right: Operand }
  | { op: "isBlank"; arg: Operand }
  | { op: "and" | "or"; args: Expr[] }
  | { op: "not"; arg: Expr };

export const EXPR_OPS = [
  "eq", "neq", "gt", "lt", "gte", "lte", "contains", "startsWith", "endsWith",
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
    case "endsWith":
      return a != null && b != null &&
        String(a).toLowerCase().endsWith(String(b).toLowerCase());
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
      case "gte": case "lte": case "contains": case "startsWith": case "endsWith":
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
 * Safe formula language for computed fields (Phase 7 depth).
 * Hand-written recursive-descent parser — identifiers, numbers,
 * quoted strings, + - * /, & (concat), comparisons (= <> > < >= <=),
 * parentheses, unary minus and an allowlist of functions. Nothing
 * else tokenises, so there is no path to code execution.
 *
 *   quantity * unit_price                     arithmetic (as before)
 *   IF(status = "Paid", amount, 0)            conditional
 *   DAYS_BETWEEN(start_date, TODAY())         date maths
 *   DATE_ADD(due_date, 7)                     date + days
 *   UPPER(CONCAT(first_name, " ", last_name)) text
 *   LOOKUP(customer, "credit_limit")          field of linked record
 *   SUM_RELATED("rent-payments", "amount")    rollup over child
 *                                             records pointing here
 *   SUM_LINKED(tags, "weight")                rollup over many-to-many
 *                                             linked records
 * LOOKUP / *_RELATED / *_LINKED need record context the pure
 * evaluator cannot fetch itself: callers pass it in FormulaContext
 * (service.ts loads it, org- and environment-scoped). Without
 * context they evaluate to null (blank), never a guessed number.
 */
export type FormulaNode =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "ref"; key: string }
  | { kind: "neg"; arg: FormulaNode }
  | { kind: "bin"; op: "+" | "-" | "*" | "/" | "&"; left: FormulaNode; right: FormulaNode }
  | { kind: "cmp"; op: "=" | "<>" | ">" | "<" | ">=" | "<="; left: FormulaNode; right: FormulaNode }
  | { kind: "call"; name: string; args: FormulaNode[] };

export interface ParsedFormula {
  ast: FormulaNode;
  refs: string[];
  functions: string[];
}

export interface FormulaContext {
  /** Child records by entity slug (for *_RELATED rollups). */
  related?: Record<string, Record<string, unknown>[]>;
  /** Linked record values by lookup field key (for LOOKUP). */
  lookupValues?: Record<string, Record<string, unknown> | null>;
  /** Linked record values by many-to-many field key (for *_LINKED). */
  linkedValues?: Record<string, Record<string, unknown>[]>;
  /** Injectable clock for TODAY() (tests). */
  today?: Date;
}

/** Allowlisted functions with [minArgs, maxArgs]. */
export const FORMULA_FUNCTIONS: Record<string, [number, number]> = {
  IF: [3, 3], COALESCE: [1, 5], ISBLANK: [1, 1],
  ROUND: [1, 2], ABS: [1, 1], MIN: [1, 10], MAX: [1, 10],
  LEN: [1, 1], UPPER: [1, 1], LOWER: [1, 1], TRIM: [1, 1],
  CONCAT: [1, 10], LEFT: [2, 2], RIGHT: [2, 2], CONTAINS: [2, 2],
  TODAY: [0, 0], DAYS_BETWEEN: [2, 2], DATE_ADD: [2, 2],
  YEAR: [1, 1], MONTH: [1, 1], DAY: [1, 1],
  LOOKUP: [2, 2],
  COUNT_RELATED: [1, 1], SUM_RELATED: [2, 2], AVG_RELATED: [2, 2],
  MIN_RELATED: [2, 2], MAX_RELATED: [2, 2],
  COUNT_LINKED: [1, 1], SUM_LINKED: [2, 2], AVG_LINKED: [2, 2],
};

const MAX_FORMULA_LEN = 500;

export function parseFormula(formula: string): ParsedFormula | { error: string } {
  const src = String(formula ?? "").trim();
  if (!src) return { error: "Formula is empty." };
  if (src.length > MAX_FORMULA_LEN)
    return { error: `Formula is too long (max ${MAX_FORMULA_LEN} chars).` };

  type Tok =
    | { t: "num"; v: number } | { t: "str"; v: string }
    | { t: "ref"; v: string } | { t: "call"; v: string }
    | { t: "op"; v: string } | { t: "lparen" } | { t: "rparen" }
    | { t: "comma" };
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "(") { toks.push({ t: "lparen" }); i++; continue; }
    if (c === ")") { toks.push({ t: "rparen" }); i++; continue; }
    if (c === ",") { toks.push({ t: "comma" }); i++; continue; }
    const two = src.slice(i, i + 2);
    if (["<>", "!=", ">=", "<="].includes(two)) {
      toks.push({ t: "op", v: two === "!=" ? "<>" : two }); i += 2; continue;
    }
    if ("+-*/&><=".includes(c)) { toks.push({ t: "op", v: c }); i++; continue; }
    if (c === '"') { // double quotes only; 'x' stays junk as before
      let j = i + 1; let out = "";
      while (j < src.length && src[j] !== c) { out += src[j]; j++; }
      if (j >= src.length) return { error: "Formula has an unterminated string." };
      if (out.length > 200) return { error: "Formula string is too long (max 200 chars)." };
      toks.push({ t: "str", v: out }); i = j + 1; continue;
    }
    const rest = src.slice(i);
    const num = rest.match(/^\d+(\.\d+)?/);
    if (num) {
      const v = Number(num[0]);
      if (!Number.isFinite(v) || Math.abs(v) > 1e15)
        return { error: "Formula number is too large." };
      toks.push({ t: "num", v }); i += num[0].length; continue;
    }
    const fieldRefM = rest.match(/^\$field\.([a-z][a-z0-9_]{0,49})/);
    if (fieldRefM) {
      if (FORBIDDEN_KEYS.has(fieldRefM[1]))
        return { error: `Formula references forbidden key “${fieldRefM[1]}”.` };
      toks.push({ t: "ref", v: fieldRefM[1] });
      i += fieldRefM[0].length;
      continue;
    }
    const ident = rest.match(/^([A-Za-z][A-Za-z0-9_]{0,49})/);
    if (ident) {
      const name = ident[1];
      const after = rest.slice(name.length).trimStart();
      if (after.startsWith("(")) {
        const fn = name.toUpperCase();
        if (!(fn in FORMULA_FUNCTIONS))
          return { error: `Formula function “${name}” is not allowed (allowed: ${Object.keys(FORMULA_FUNCTIONS).join(", ")}).` };
        toks.push({ t: "call", v: fn });
      } else {
        if (!/^[a-z][a-z0-9_]*$/.test(name))
          return { error: `Formula field “${name}” must be a lowercase field key.` };
        if (FORBIDDEN_KEYS.has(name))
          return { error: `Formula references forbidden key “${name}”.` };
        toks.push({ t: "ref", v: name });
      }
      i += name.length;
      continue;
    }
    return { error: `Formula has an unexpected character “${c}” (allowed: field keys, numbers, "strings", + - * / &, comparisons, functions and parentheses).` };
  }

  let pos = 0;
  const peek = () => toks[pos];
  const isOp = (v: string[]) =>
    peek()?.t === "op" && v.includes((peek() as { v: string }).v);

  function parseComparison(depth: number): FormulaNode | { error: string } {
    if (depth > 40) return { error: "Formula nested too deep." };
    const left = parseConcat(depth + 1);
    if ("error" in left) return left;
    if (isOp(["=", "<>", ">", "<", ">=", "<="])) {
      const op = (toks[pos++] as { v: "=" | "<>" | ">" | "<" | ">=" | "<=" }).v;
      const right = parseConcat(depth + 1);
      if ("error" in right) return right;
      return { kind: "cmp", op, left, right };
    }
    return left;
  }
  function parseConcat(depth: number): FormulaNode | { error: string } {
    let left = parseExpr(depth + 1);
    if ("error" in left) return left;
    while (isOp(["&"])) {
      pos++;
      const right = parseExpr(depth + 1);
      if ("error" in right) return right;
      left = { kind: "bin", op: "&", left, right };
    }
    return left;
  }
  function parseExpr(depth: number): FormulaNode | { error: string } {
    if (depth > 40) return { error: "Formula nested too deep." };
    let left = parseTerm(depth + 1);
    if ("error" in left) return left;
    while (isOp(["+", "-"])) {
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
    while (isOp(["*", "/"])) {
      const op = (toks[pos++] as { v: "*" | "/" }).v;
      const right = parseFactor(depth + 1);
      if ("error" in right) return right;
      left = { kind: "bin", op, left, right };
    }
    return left;
  }
  function parseFactor(depth: number): FormulaNode | { error: string } {
    if (depth > 40) return { error: "Formula nested too deep." };
    const tok = toks[pos++];
    if (!tok) return { error: "Formula ends unexpectedly." };
    if (tok.t === "num") return { kind: "num", value: tok.v };
    if (tok.t === "str") return { kind: "str", value: tok.v };
    if (tok.t === "ref") return { kind: "ref", key: tok.v };
    if (tok.t === "call") {
      if (toks[pos++]?.t !== "lparen")
        return { error: `Formula function ${tok.v} needs “(”.` };
      const args: FormulaNode[] = [];
      if (peek()?.t !== "rparen") {
        for (;;) {
          const arg = parseComparison(depth + 1);
          if ("error" in arg) return arg;
          args.push(arg);
          if (peek()?.t === "comma") { pos++; continue; }
          break;
        }
      }
      if (toks[pos++]?.t !== "rparen")
        return { error: `Formula function ${tok.v} is missing a closing “)”.` };
      const [min, max] = FORMULA_FUNCTIONS[tok.v];
      if (args.length < min || args.length > max)
        return { error: `Formula function ${tok.v} takes ${min === max ? min : `${min}–${max}`} argument(s), got ${args.length}.` };
      return { kind: "call", name: tok.v, args };
    }
    if (tok.t === "op" && tok.v === "-") {
      const arg = parseFactor(depth + 1);
      return "error" in arg ? arg : { kind: "neg", arg };
    }
    if (tok.t === "lparen") {
      const inner = parseComparison(depth + 1);
      if ("error" in inner) return inner;
      if (toks[pos++]?.t !== "rparen") return { error: "Formula is missing a closing “)”." };
      return inner;
    }
    return { error: "Formula has an unexpected token." };
  }

  const ast = parseComparison(0);
  if ("error" in ast) return ast;
  if (pos !== toks.length) return { error: "Formula has trailing content after a complete expression." };
  const refs: string[] = [];
  const functions: string[] = [];
  const collect = (n: FormulaNode): void => {
    if (n.kind === "ref" && !refs.includes(n.key)) refs.push(n.key);
    if (n.kind === "neg") collect(n.arg);
    if (n.kind === "bin" || n.kind === "cmp") { collect(n.left); collect(n.right); }
    if (n.kind === "call") {
      if (!functions.includes(n.name)) functions.push(n.name);
      n.args.forEach(collect);
    }
  };
  collect(ast);
  return { ast, refs, functions };
}

/** Entity slugs a formula rolls up over (*_RELATED first argument). */
export function formulaRelatedEntities(
  formula: string | ParsedFormula,
): string[] {
  const parsed = typeof formula === "string" ? parseFormula(formula) : formula;
  if ("error" in parsed) return [];
  const out: string[] = [];
  const walk = (n: FormulaNode): void => {
    if (n.kind === "call") {
      if (n.name.endsWith("_RELATED") && n.args[0]?.kind === "str" &&
          !out.includes(n.args[0].value)) out.push(n.args[0].value);
      n.args.forEach(walk);
    }
    if (n.kind === "neg") walk(n.arg);
    if (n.kind === "bin" || n.kind === "cmp") { walk(n.left); walk(n.right); }
  };
  walk(parsed.ast);
  return out;
}

type FormulaType = "number" | "text" | "date" | "bool" | "unknown";

const FIELD_FORMULA_TYPE: Record<string, FormulaType> = {
  number: "number", currency: "number", computed: "number",
  text: "text", textarea: "text", select: "text", email: "text",
  phone: "text", user: "text", lookup: "text", file: "text",
  date: "date", datetime: "date", checkbox: "bool",
  "multi-select": "unknown", "many-to-many": "unknown",
};

const CALL_RETURN_TYPE: Record<string, FormulaType> = {
  ROUND: "number", ABS: "number", MIN: "number", MAX: "number",
  LEN: "number", DAYS_BETWEEN: "number", YEAR: "number",
  MONTH: "number", DAY: "number",
  UPPER: "text", LOWER: "text", TRIM: "text", CONCAT: "text",
  LEFT: "text", RIGHT: "text",
  TODAY: "date", DATE_ADD: "date",
  ISBLANK: "bool", CONTAINS: "bool",
  LOOKUP: "unknown",
  COUNT_RELATED: "number", SUM_RELATED: "number", AVG_RELATED: "number",
  MIN_RELATED: "number", MAX_RELATED: "number",
  COUNT_LINKED: "number", SUM_LINKED: "number", AVG_LINKED: "number",
};

/**
 * Validate a formula against the entity's fields: every ref must
 * exist; arithmetic operands must be numeric (a text/select field in
 * `quantity * status` is still rejected, as before); LOOKUP /
 * *_LINKED first arguments must be link fields; *_RELATED entity
 * slugs and rolled-up field keys must be well-formed. Self-reference
 * is checked by the caller, which knows the field's own key.
 */
export function validateFormula(
  formula: string,
  fields: { key: string; type: string }[]
): string[] {
  const parsed = parseFormula(formula);
  if ("error" in parsed) return [parsed.error];
  const errors: string[] = [];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const key of parsed.refs)
    if (!byKey.has(key))
      errors.push(`Formula references unknown field “${key}”.`);

  const nodeType = (n: FormulaNode): FormulaType => {
    switch (n.kind) {
      case "num": return "number";
      case "str": return "text";
      case "ref": return FIELD_FORMULA_TYPE[byKey.get(n.key)?.type ?? ""] ?? "unknown";
      case "neg": return "number";
      case "cmp": return "bool";
      case "bin":
        if (n.op === "&") return "text";
        if (n.op === "-" && nodeType(n.left) === "date" &&
            nodeType(n.right) === "date") return "number";
        if (n.op === "+" && (nodeType(n.left) === "date" ||
            nodeType(n.right) === "date")) return "date";
        return "number";
      case "call":
        if (n.name === "IF") {
          const a = nodeType(n.args[1]); const b = nodeType(n.args[2]);
          return a === b ? a : "unknown";
        }
        if (n.name === "COALESCE")
          return n.args.map(nodeType).find((t) => t !== "unknown") ?? "unknown";
        return CALL_RETURN_TYPE[n.name] ?? "unknown";
    }
  };

  const describe = (n: FormulaNode): string =>
    n.kind === "ref"
      ? `field “${n.key}” is ${byKey.get(n.key)?.type ?? "unknown"}, not numeric`
      : "a text value cannot be used in arithmetic";

  const walk = (n: FormulaNode): void => {
    if (n.kind === "bin" && n.op !== "&") {
      const lt = nodeType(n.left); const rt = nodeType(n.right);
      const dateOk = (n.op === "-" && lt === "date" && rt === "date") ||
        (n.op === "+" && ((lt === "date" && rt === "number") ||
          (lt === "number" && rt === "date")));
      if (!dateOk) {
        if (lt !== "number" && lt !== "unknown")
          errors.push(`Formula: ${describe(n.left)}.`);
        if (rt !== "number" && rt !== "unknown")
          errors.push(`Formula: ${describe(n.right)}.`);
      }
      walk(n.left); walk(n.right);
    } else if (n.kind === "bin" || n.kind === "cmp") {
      walk(n.left); walk(n.right);
    } else if (n.kind === "neg") {
      walk(n.arg);
    } else if (n.kind === "call") {
      if (n.name === "LOOKUP" || n.name.endsWith("_LINKED")) {
        const first = n.args[0];
        if (first.kind !== "ref")
          errors.push(`Formula ${n.name} first argument must be a link field key.`);
        else {
          const f = byKey.get(first.key);
          if (f && !["lookup", "many-to-many"].includes(f.type))
            errors.push(`Formula ${n.name} field “${first.key}” is ${f.type}, not a lookup/many-to-many field.`);
        }
        if (n.args[1] && n.args[1].kind !== "str")
          errors.push(`Formula ${n.name} second argument must be a quoted field key, e.g. ${n.name}(customer, "amount").`);
        else if (n.args[1]?.kind === "str" &&
            !/^[a-z][a-z0-9_]{0,49}$/.test(n.args[1].value))
          errors.push(`Formula ${n.name} field key “${n.args[1].value}” is not valid.`);
      }
      if (n.name.endsWith("_RELATED")) {
        const first = n.args[0];
        if (first.kind !== "str" ||
            !/^[a-z0-9][a-z0-9-]{0,49}$/.test(first.value))
          errors.push(`Formula ${n.name} first argument must be a quoted entity slug, e.g. ${n.name}("rent-payments", "amount").`);
        if (n.args[1] && n.args[1].kind !== "str")
          errors.push(`Formula ${n.name} second argument must be a quoted field key.`);
        else if (n.args[1]?.kind === "str" &&
            !/^[a-z][a-z0-9_]{0,49}$/.test(n.args[1].value))
          errors.push(`Formula ${n.name} field key “${n.args[1].value}” is not valid.`);
      }
      n.args.forEach(walk);
    }
  };
  walk(parsed.ast);
  return [...new Set(errors)];
}

export type FormulaValue = string | number | boolean | null;

const asNumber = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" &&
      Number.isFinite(Number(v))) return Number(v);
  return null;
};
const asDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const truthy = (v: FormulaValue): boolean =>
  v !== null && v !== false && v !== "" && v !== 0 &&
  !(typeof v === "string" && /^(false|no|0)$/i.test(v.trim()));

/**
 * Evaluate a formula to a number, text, boolean or ISO date string.
 * Missing inputs, unknown lookups and division by zero yield null
 * (shown blank), never NaN/Infinity or a guessed value.
 */
export function evaluateFormulaValue(
  formula: string | ParsedFormula, values: Record<string, unknown>,
  ctx: FormulaContext = {},
): FormulaValue {
  const parsed = typeof formula === "string" ? parseFormula(formula) : formula;
  if ("error" in parsed) return null;

  const aggregate = (
    rows: Record<string, unknown>[] | undefined,
    name: string, fieldKey: string | undefined,
  ): FormulaValue => {
    if (!rows) return null; // no context supplied — blank, not zero-guessed
    if (name.startsWith("COUNT")) return rows.length;
    const nums = rows.map((r) => asNumber(r[fieldKey ?? ""]))
      .filter((n): n is number => n !== null);
    if (!nums.length) return name.startsWith("SUM") ? 0 : null;
    if (name.startsWith("SUM")) return nums.reduce((a, b) => a + b, 0);
    if (name.startsWith("AVG"))
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    if (name.startsWith("MIN")) return Math.min(...nums);
    return Math.max(...nums);
  };

  const walk = (n: FormulaNode): FormulaValue => {
    switch (n.kind) {
      case "num": return n.value;
      case "str": return n.value;
      case "ref": {
        const v = values[n.key];
        if (v == null || v === "") return null;
        if (typeof v === "number" || typeof v === "boolean") return v;
        if (typeof v === "string") return asNumber(v) ?? v;
        return null; // arrays (multi-select / many-to-many) are not scalars
      }
      case "neg": {
        const a = asNumber(walk(n.arg));
        return a === null ? null : -a;
      }
      case "cmp": {
        const l = walk(n.left); const r = walk(n.right);
        if (l === null || r === null)
          return n.op === "<>" ? l !== r : n.op === "=" ? l === r : false;
        const ln = asNumber(l); const rn = asNumber(r);
        const [x, y] = ln !== null && rn !== null
          ? [ln, rn] : [String(l).toLowerCase(), String(r).toLowerCase()];
        switch (n.op) {
          case "=": return x === y;
          case "<>": return x !== y;
          case ">": return x > y;
          case "<": return x < y;
          case ">=": return x >= y;
          case "<=": return x <= y;
        }
        return false;
      }
      case "bin": {
        if (n.op === "&") {
          const l = walk(n.left); const r = walk(n.right);
          if (l === null && r === null) return null;
          return `${l ?? ""}${r ?? ""}`;
        }
        const lv = walk(n.left); const rv = walk(n.right);
        const ld = asDate(lv); const rd = asDate(rv);
        if (n.op === "-" && ld && rd)
          return Math.round((ld.getTime() - rd.getTime()) / 86400000);
        if (n.op === "+" && ld && asNumber(rv) !== null) {
          const d = new Date(ld); d.setUTCDate(d.getUTCDate() + asNumber(rv)!);
          return isoDate(d);
        }
        if (n.op === "+" && rd && asNumber(lv) !== null) {
          const d = new Date(rd); d.setUTCDate(d.getUTCDate() + asNumber(lv)!);
          return isoDate(d);
        }
        const l = asNumber(lv); const r = asNumber(rv);
        if (l === null || r === null) return null;
        if (n.op === "+") return l + r;
        if (n.op === "-") return l - r;
        if (n.op === "*") return l * r;
        return r === 0 ? null : l / r;
      }
      case "call": {
        const arg = (i: number) => walk(n.args[i]);
        switch (n.name) {
          case "IF": return truthy(arg(0)) ? arg(1) : arg(2);
          case "COALESCE": {
            for (const a of n.args) { const v = walk(a); if (v !== null && v !== "") return v; }
            return null;
          }
          case "ISBLANK": { const v = arg(0); return v === null || v === ""; }
          case "ROUND": {
            const v = asNumber(arg(0)); const places = asNumber(arg(1)) ?? 0;
            if (v === null) return null;
            const f = 10 ** Math.min(6, Math.max(0, Math.trunc(places)));
            return Math.round(v * f) / f;
          }
          case "ABS": { const v = asNumber(arg(0)); return v === null ? null : Math.abs(v); }
          case "MIN": case "MAX": {
            const nums = n.args.map((a) => asNumber(walk(a)))
              .filter((v): v is number => v !== null);
            if (!nums.length) return null;
            return n.name === "MIN" ? Math.min(...nums) : Math.max(...nums);
          }
          case "LEN": { const v = arg(0); return v === null ? null : String(v).length; }
          case "UPPER": { const v = arg(0); return v === null ? null : String(v).toUpperCase(); }
          case "LOWER": { const v = arg(0); return v === null ? null : String(v).toLowerCase(); }
          case "TRIM": { const v = arg(0); return v === null ? null : String(v).trim(); }
          case "CONCAT": {
            const parts = n.args.map((a) => walk(a));
            if (parts.every((p) => p === null)) return null;
            return parts.map((p) => p ?? "").join("");
          }
          case "LEFT": case "RIGHT": {
            const v = arg(0); const count = asNumber(arg(1));
            if (v === null || count === null) return null;
            const s = String(v); const k = Math.max(0, Math.trunc(count));
            return n.name === "LEFT" ? s.slice(0, k) : s.slice(Math.max(0, s.length - k));
          }
          case "CONTAINS": {
            const v = arg(0); const needle = arg(1);
            return v !== null && needle !== null &&
              String(v).toLowerCase().includes(String(needle).toLowerCase());
          }
          case "TODAY": return isoDate(ctx.today ?? new Date());
          case "DAYS_BETWEEN": {
            const a = asDate(arg(0)); const b = asDate(arg(1));
            return a && b
              ? Math.round((b.getTime() - a.getTime()) / 86400000) : null;
          }
          case "DATE_ADD": {
            const a = asDate(arg(0)); const days = asNumber(arg(1));
            if (!a || days === null) return null;
            const d = new Date(a); d.setUTCDate(d.getUTCDate() + Math.trunc(days));
            return isoDate(d);
          }
          case "YEAR": case "MONTH": case "DAY": {
            const a = asDate(arg(0));
            if (!a) return null;
            return n.name === "YEAR" ? a.getUTCFullYear()
              : n.name === "MONTH" ? a.getUTCMonth() + 1 : a.getUTCDate();
          }
          case "LOOKUP": {
            const field = n.args[0].kind === "ref" ? n.args[0].key : "";
            const key = n.args[1].kind === "str" ? n.args[1].value : "";
            const row = ctx.lookupValues?.[field];
            if (!row) return null;
            const v = row[key];
            if (v == null || v === "") return null;
            if (typeof v === "number" || typeof v === "boolean") return v;
            return typeof v === "string" ? asNumber(v) ?? v : null;
          }
          default: {
            if (n.name.endsWith("_RELATED")) {
              const entity = n.args[0].kind === "str" ? n.args[0].value : "";
              const key = n.args[1]?.kind === "str" ? n.args[1].value : undefined;
              return aggregate(ctx.related?.[entity], n.name, key);
            }
            if (n.name.endsWith("_LINKED")) {
              const field = n.args[0].kind === "ref" ? n.args[0].key : "";
              const key = n.args[1]?.kind === "str" ? n.args[1].value : undefined;
              return aggregate(ctx.linkedValues?.[field], n.name, key);
            }
            return null;
          }
        }
      }
    }
  };
  const result = walk(parsed.ast);
  if (typeof result === "number")
    return Number.isFinite(result) ? Math.round(result * 100) / 100 : null;
  if (typeof result === "string") return result.slice(0, 1000);
  return result;
}

/**
 * Numeric view of a formula (the original contract): text/boolean
 * results and missing inputs yield null. Callers that can store text
 * computed values use evaluateFormulaValue.
 */
export function evaluateFormula(
  formula: string | ParsedFormula, values: Record<string, unknown>,
  ctx: FormulaContext = {},
): number | null {
  const result = evaluateFormulaValue(formula, values, ctx);
  return typeof result === "number" ? result : null;
}
