import type { CalcResult } from "../types/command";

const ALLOWED_FUNCTIONS = new Set([
  "sqrt",
  "abs",
  "round",
  "floor",
  "ceil",
  "sin",
  "cos",
  "tan",
  "log",
  "log10",
  "exp",
  "pow",
  "min",
  "max",
]);

const ALLOWED_CONSTANTS = new Map<string, number>([
  ["pi", Math.PI],
  ["e", Math.E],
]);

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "%" | "^" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

const MAX_TOKENS = 256;
const MAX_DEPTH = 64;

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    if (tokens.length >= MAX_TOKENS) {
      throw new Error("表达式过长");
    }
    const ch = expr[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      let numStr = "";
      let seenDot = false;
      while (i < expr.length) {
        const c = expr[i];
        if (c >= "0" && c <= "9") {
          numStr += c;
          i++;
        } else if (c === "." && !seenDot) {
          seenDot = true;
          numStr += c;
          i++;
        } else {
          break;
        }
      }
      // Scientific notation (e.g. 1e5, 2.5e-3)
      if (i < expr.length && (expr[i] === "e" || expr[i] === "E")) {
        const next = expr[i + 1];
        const next2 = expr[i + 2];
        const hasSignedExp =
          (next === "+" || next === "-") &&
          next2 !== undefined &&
          next2 >= "0" &&
          next2 <= "9";
        const hasUnsignedExp = next !== undefined && next >= "0" && next <= "9";
        if (hasSignedExp || hasUnsignedExp) {
          numStr += expr[i++];
          if (expr[i] === "+" || expr[i] === "-") {
            numStr += expr[i++];
          }
          while (i < expr.length && expr[i] >= "0" && expr[i] <= "9") {
            numStr += expr[i++];
          }
        }
      }
      if (numStr === "." || numStr === "") {
        throw new Error("无效数字");
      }
      const value = Number(numStr);
      if (!Number.isFinite(value)) {
        throw new Error("数字超出范围");
      }
      tokens.push({ type: "number", value });
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      let ident = "";
      while (i < expr.length) {
        const c = expr[i];
        if (
          (c >= "a" && c <= "z") ||
          (c >= "A" && c <= "Z") ||
          (c >= "0" && c <= "9")
        ) {
          ident += c;
          i++;
        } else {
          break;
        }
      }
      tokens.push({ type: "ident", value: ident.toLowerCase() });
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%" || ch === "^") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    throw new Error(`不支持的字符: ${ch}`);
  }

  return tokens;
}

function callMathFunction(name: string, args: number[]): number {
  switch (name) {
    case "sqrt":
      if (args.length !== 1) throw new Error("sqrt 需要 1 个参数");
      return Math.sqrt(args[0]);
    case "abs":
      if (args.length !== 1) throw new Error("abs 需要 1 个参数");
      return Math.abs(args[0]);
    case "round":
      if (args.length === 1) return Math.round(args[0]);
      if (args.length === 2) {
        const factor = Math.pow(10, Math.round(args[1]));
        return Math.round(args[0] * factor) / factor;
      }
      throw new Error("round 需要 1 或 2 个参数");
    case "floor":
      if (args.length !== 1) throw new Error("floor 需要 1 个参数");
      return Math.floor(args[0]);
    case "ceil":
      if (args.length !== 1) throw new Error("ceil 需要 1 个参数");
      return Math.ceil(args[0]);
    case "sin":
      if (args.length !== 1) throw new Error("sin 需要 1 个参数");
      return Math.sin(args[0]);
    case "cos":
      if (args.length !== 1) throw new Error("cos 需要 1 个参数");
      return Math.cos(args[0]);
    case "tan":
      if (args.length !== 1) throw new Error("tan 需要 1 个参数");
      return Math.tan(args[0]);
    case "log":
      if (args.length === 1) return Math.log(args[0]);
      if (args.length === 2) return Math.log(args[0]) / Math.log(args[1]);
      throw new Error("log 需要 1 或 2 个参数");
    case "log10":
      if (args.length !== 1) throw new Error("log10 需要 1 个参数");
      return Math.log10(args[0]);
    case "exp":
      if (args.length !== 1) throw new Error("exp 需要 1 个参数");
      return Math.exp(args[0]);
    case "pow":
      if (args.length !== 2) throw new Error("pow 需要 2 个参数");
      return Math.pow(args[0], args[1]);
    case "min":
      if (args.length < 1) throw new Error("min 至少需要 1 个参数");
      return Math.min(...args);
    case "max":
      if (args.length < 1) throw new Error("max 至少需要 1 个参数");
      return Math.max(...args);
    default:
      throw new Error(`不支持的函数: ${name}`);
  }
}

/**
 * Zero-dependency recursive-descent safe arithmetic evaluator.
 * Precedence (low -> high):
 *   expr    := addSub
 *   addSub  := mulDiv ( ('+' | '-') mulDiv )*
 *   mulDiv  := unary ( ('*' | '/' | '%') unary | implicitPrimary )*
 *   unary   := ('+' | '-') unary | power
 *   power   := postfix ( '^' unary )?   (right-associative; -2^2 === -4, 2^-3 === 0.125)
 *   postfix := primary ( '%' when followed by op | rparen | comma | EOF )*
 *   primary := NUMBER | CONST | IDENT '(' args ')' | '(' expr ')'
 */
function evaluateSafe(expr: string): number {
  const tokens = tokenize(expr);
  if (tokens.length === 0) {
    throw new Error("空算式");
  }
  let pos = 0;

  const peek = (offset = 0): Token | undefined => tokens[pos + offset];
  const consume = (): Token => tokens[pos++];

  const isPostfixPercent = (): boolean => {
    const cur = peek(0);
    if (!cur || cur.type !== "op" || cur.value !== "%") return false;
    const after = peek(1);
    return (
      !after ||
      after.type === "op" ||
      after.type === "rparen" ||
      after.type === "comma"
    );
  };

  const parseAddSub = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    let left = parseMulDiv(depth + 1);
    while (true) {
      const tok = peek();
      if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume();
        const right = parseMulDiv(depth + 1);
        left = tok.value === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const canStartImplicitMul = (tok: Token | undefined): boolean => {
    if (!tok) return false;
    return tok.type === "lparen" || tok.type === "ident";
  };

  const parseMulDiv = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    let left = parseUnary(depth + 1);
    while (true) {
      const tok = peek();
      if (
        tok &&
        tok.type === "op" &&
        (tok.value === "*" || tok.value === "/" || tok.value === "%")
      ) {
        consume();
        const right = parseUnary(depth + 1);
        if (tok.value === "*") {
          left *= right;
        } else if (tok.value === "/") {
          left /= right;
        } else {
          left %= right;
        }
      } else if (canStartImplicitMul(tok)) {
        // Implicit multiplication: 2pi, 2(3+4), (2+3)(4+5), 2sqrt(9)
        const right = parsePower(depth + 1);
        left *= right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    const tok = peek();
    if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
      consume();
      const val = parseUnary(depth + 1);
      return tok.value === "-" ? -val : val;
    }
    return parsePower(depth + 1);
  };

  const parsePower = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    const base = parsePostfix(depth + 1);
    const tok = peek();
    if (tok && tok.type === "op" && tok.value === "^") {
      consume();
      const exp = parseUnary(depth + 1);
      return Math.pow(base, exp);
    }
    return base;
  };

  const parsePostfix = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    let val = parsePrimary(depth + 1);
    while (isPostfixPercent()) {
      consume();
      val /= 100;
    }
    return val;
  };

  const parsePrimary = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("表达式嵌套过深");
    const tok = peek();
    if (!tok) {
      throw new Error("算式不完整");
    }
    if (tok.type === "number") {
      consume();
      return tok.value;
    }
    if (tok.type === "ident") {
      consume();
      const next = peek();
      if (next && next.type === "lparen") {
        if (!ALLOWED_FUNCTIONS.has(tok.value)) {
          throw new Error(`不支持的函数: ${tok.value}`);
        }
        consume(); // '('
        const args: number[] = [];
        if (peek()?.type !== "rparen") {
          while (true) {
            args.push(parseAddSub(depth + 1));
            const sep = peek();
            if (sep && sep.type === "comma") {
              consume();
            } else {
              break;
            }
          }
        }
        if (peek()?.type !== "rparen") {
          throw new Error("缺少右括号");
        }
        consume(); // ')'
        return callMathFunction(tok.value, args);
      }
      const constVal = ALLOWED_CONSTANTS.get(tok.value);
      if (constVal !== undefined) {
        return constVal;
      }
      throw new Error(`不支持的标识符: ${tok.value}`);
    }
    if (tok.type === "lparen") {
      consume();
      const val = parseAddSub(depth + 1);
      if (peek()?.type !== "rparen") {
        throw new Error("缺少右括号");
      }
      consume();
      return val;
    }
    throw new Error("算式语法有误");
  };

  const value = parseAddSub(0);
  if (pos !== tokens.length) {
    throw new Error("存在多余字符");
  }
  return value;
}

function normalizeExpr(raw: string): string {
  return raw
    .trim()
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/，/g, ",")
    .replace(/＝/g, "=")
    .replace(/=+$/, "")
    .trim();
}

export function looksLikeMathExpression(raw: string): boolean {
  const expr = normalizeExpr(raw);
  if (!expr) return false;
  // Never steal web search prefixes like "g 1+1" or Chinese words
  if (/^[\u4e00-\u9fa5]/.test(expr)) return false;
  if (/^(g|b|gh)\s+/i.test(expr)) return false;

  // Reject characters outside safe math alphabet
  if (!/^[0-9a-zA-Z+\-*/%^().,\s]+$/.test(expr)) return false;

  const hasOperator = /[+\-*/%^]/.test(expr);
  const words = expr.match(/[a-zA-Z]+/g) ?? [];
  const allWordsAllowed = words.every((w) => {
    const lower = w.toLowerCase();
    return ALLOWED_FUNCTIONS.has(lower) || ALLOWED_CONSTANTS.has(lower);
  });
  if (!allWordsAllowed) return false;

  const hasFuncCall = words.some((w) => ALLOWED_FUNCTIONS.has(w.toLowerCase()));
  const hasPi = words.some((w) => w.toLowerCase() === "pi");
  const hasDigit = /\d/.test(expr);

  // Require operator + digit, allowed function call with parens, or implicit pi multiplication (e.g. 2pi)
  if (hasFuncCall && expr.includes("(")) return true;
  if (hasOperator && hasDigit) return true;
  if (hasPi && hasDigit) return true;
  return false;
}

function isIncompleteExpression(expr: string): boolean {
  if (/[+\-*/^,(]\s*$/.test(expr)) return true;
  const open = (expr.match(/\(/g) ?? []).length;
  const close = (expr.match(/\)/g) ?? []).length;
  return open > close;
}

function toCleanRaw(value: number): string {
  // Eliminate floating-point noise like 0.1 + 0.2 = 0.30000000000000004
  const rounded = Number(value.toPrecision(12));
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

export interface CalcFormatOptions {
  precision?: number;
  thousandsSeparator?: boolean;
}

function formatDisplay(
  value: number,
  expr: string,
  options?: CalcFormatOptions
): string {
  const cleaned = Number(value.toPrecision(12));
  const safeVal = Object.is(cleaned, -0) ? 0 : cleaned;
  const absVal = Math.abs(safeVal);
  if (absVal !== 0 && (absVal >= 1e12 || absVal < 1e-6)) {
    return safeVal.toExponential(4);
  }
  const precision = Math.max(0, Math.min(12, Math.floor(options?.precision ?? 6)));
  const useGrouping = options?.thousandsSeparator !== false;
  const hasDecimalInExpr = /\./.test(expr);
  const isInteger = Number.isInteger(safeVal);
  return new Intl.NumberFormat("en-US", {
    useGrouping,
    minimumFractionDigits: hasDecimalInExpr || !isInteger ? Math.min(2, precision) : 0,
    maximumFractionDigits: precision,
  }).format(safeVal);
}

/**
 * Synchronous zero-debounce calculator evaluation.
 * MUST be invoked directly inside onChange (never debounced or deferred).
 */
export function evaluateExpression(
  rawInput: string,
  options?: CalcFormatOptions
): CalcResult | null {
  if (!looksLikeMathExpression(rawInput)) {
    return null;
  }
  const expr = normalizeExpr(rawInput);

  if (isIncompleteExpression(expr)) {
    return {
      status: "incomplete",
      expression: expr,
      message: "等待补充算式…",
    };
  }

  try {
    const result = evaluateSafe(expr);
    if (typeof result !== "number" || !Number.isFinite(result)) {
      return {
        status: "error",
        expression: expr,
        message: "算式无法计算（请检查除数或括号）",
      };
    }
    return {
      status: "ok",
      expression: expr,
      rawValue: toCleanRaw(result),
      displayValue: formatDisplay(result, expr, options),
    };
  } catch {
    return {
      status: "error",
      expression: expr,
      message: "算式语法有误，请检查括号或运算符",
    };
  }
}
