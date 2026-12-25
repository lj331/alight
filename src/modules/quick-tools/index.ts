import { looksLikeMathExpression } from "../../core/calculator";
import type { FxRatesPayload, LauncherModule, ResultRowModel } from "../../core/types";

export interface QuickToolDrawerEntry {
  id: string;
  label: string;
  value: string;
  copyValue: string;
  meta?: string;
  swatchColor?: string;
}

export interface QuickToolResult {
  kind: "currency" | "unit" | "timestamp" | "color" | "radix";
  badgeText: string;
  shortBadge: string;
  expression: string;
  primaryText: string;
  rawValue: string;
  secondaryText?: string;
  drawerTitle?: string;
  drawerItems?: QuickToolDrawerEntry[];
}

const CURRENCY_LABEL_ZH: Record<string, string> = {
  CNY: "人民币",
  USD: "美元",
  EUR: "欧元",
  JPY: "日元",
  HKD: "港币",
  GBP: "英镑",
  KRW: "韩元",
  TWD: "新台币",
  SGD: "新加坡元",
  AUD: "澳元",
  CAD: "加元",
  CHF: "瑞士法郎",
  THB: "泰铢",
  MYR: "林吉特",
};

const POPULAR_FX_TARGETS = [
  "CNY",
  "USD",
  "EUR",
  "JPY",
  "HKD",
  "GBP",
  "TWD",
  "SGD",
  "KRW",
];

const CURRENCY_USD_RATE: Record<string, number> = {
  USD: 1,
  CNY: 7.25,
  EUR: 0.92,
  JPY: 154.0,
  HKD: 7.8,
  GBP: 0.79,
  KRW: 1380.0,
  TWD: 32.3,
  SGD: 1.34,
  AUD: 1.53,
  CAD: 1.39,
  CHF: 0.88,
  THB: 34.5,
  MYR: 4.42,
};

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  EUR: "€",
  JPY: "¥",
  HKD: "HK$",
  GBP: "£",
  KRW: "₩",
  TWD: "NT$",
  SGD: "S$",
  AUD: "A$",
  CAD: "C$",
  CHF: "CHF ",
  THB: "฿",
  MYR: "RM ",
};

const CURRENCY_ALIAS_ENTRIES: Array<[string, string]> = [
  // Multi-char / specific first
  ["马来西亚林吉特", "MYR"],
  ["新加坡元", "SGD"],
  ["瑞士法郎", "CHF"],
  ["新台币", "TWD"],
  ["元人民币", "CNY"],
  ["人民币", "CNY"],
  ["软妹币", "CNY"],
  ["毛爷爷", "CNY"],
  ["林吉特", "MYR"],
  ["块钱", "CNY"],
  ["美元", "USD"],
  ["美金", "USD"],
  ["美刀", "USD"],
  ["刀乐", "USD"],
  ["日元", "JPY"],
  ["日圆", "JPY"],
  ["日币", "JPY"],
  ["欧元", "EUR"],
  ["港币", "HKD"],
  ["港元", "HKD"],
  ["港纸", "HKD"],
  ["英镑", "GBP"],
  ["韩元", "KRW"],
  ["韩币", "KRW"],
  ["台币", "TWD"],
  ["新币", "SGD"],
  ["澳元", "AUD"],
  ["澳币", "AUD"],
  ["加元", "CAD"],
  ["加币", "CAD"],
  ["瑞郎", "CHF"],
  ["泰铢", "THB"],
  ["马币", "MYR"],
  ["rmb", "CNY"],
  ["cny", "CNY"],
  ["usd", "USD"],
  ["eur", "EUR"],
  ["jpy", "JPY"],
  ["hkd", "HKD"],
  ["gbp", "GBP"],
  ["krw", "KRW"],
  ["twd", "TWD"],
  ["sgd", "SGD"],
  ["aud", "AUD"],
  ["cad", "CAD"],
  ["chf", "CHF"],
  ["thb", "THB"],
  ["myr", "MYR"],
  ["hk$", "HKD"],
  ["nt$", "TWD"],
  ["s$", "SGD"],
  ["a$", "AUD"],
  ["c$", "CAD"],
  ["rm", "MYR"],
  ["元", "CNY"],
  ["块", "CNY"],
  ["刀", "USD"],
  ["欧", "EUR"],
  ["镑", "GBP"],
  ["円", "JPY"],
  ["¥", "CNY"],
  ["￥", "CNY"],
  ["$", "USD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["₩", "KRW"],
  ["฿", "THB"],
];

const CURRENCY_ALIAS_MAP = new Map<string, string>(
  CURRENCY_ALIAS_ENTRIES.map(([k, v]) => [k.toLowerCase(), v])
);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CURRENCY_ALIAS_PATTERN = [...CURRENCY_ALIAS_ENTRIES]
  .sort((a, b) => b[0].length - a[0].length)
  .map(([alias]) => escapeRegex(alias))
  .join("|");

const LEADING_SYMBOL_ENTRIES: Array<[string, string]> = [
  ["hk$", "HKD"],
  ["nt$", "TWD"],
  ["s$", "SGD"],
  ["a$", "AUD"],
  ["c$", "CAD"],
  ["rm", "MYR"],
  ["¥", "CNY"],
  ["￥", "CNY"],
  ["$", "USD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["₩", "KRW"],
  ["฿", "THB"],
];

const LEADING_SYMBOL_PATTERN = LEADING_SYMBOL_ENTRIES.map(([s]) =>
  escapeRegex(s)
).join("|");

export const DEFAULT_COLLOQUIAL_CONNECTORS: readonly string[] = [
  "可以换算成",
  "可以换多少",
  "可以换成",
  "可以转成",
  "能换算成",
  "能换多少",
  "能换成",
  "能转成",
  "相当于多少",
  "相当于几",
  "约等于多少",
  "大概是多少",
  "大概多少",
  "大约是多少",
  "大约多少",
  "折合多少",
  "折合成",
  "折合为",
  "换算成",
  "换算为",
  "兑换成",
  "兑换为",
  "等于多少",
  "等于几",
  "换多少",
  "是多少",
  "有多少",
  "合多少",
  "成多少",
  "转多少",
  "算多少",
  "相当于",
  "约等于",
  "换算",
  "换成",
  "兑换",
  "转成",
  "转为",
  "折合",
  "等于",
  "变成",
  "是几",
  "合几",
  "换",
  "转",
  "兑",
  "合",
  "到",
];

/**
 * Returns user-configured colloquial connectors, or defaults when unset.
 * An explicit empty array stays empty (Rule H: no silent resurrection).
 */
export function getEffectiveConnectors(
  config?: Record<string, unknown>
): string[] {
  if (Array.isArray(config?.connectors)) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of config.connectors) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  }
  return [...DEFAULT_COLLOQUIAL_CONNECTORS];
}

let cachedConnectorKey = "";
let cachedConnectorPattern = "";

function buildConnectorPattern(connectors: readonly string[]): string {
  const key = connectors.join("\0");
  if (key === cachedConnectorKey && cachedConnectorPattern) {
    return cachedConnectorPattern;
  }
  const escaped = [...connectors]
    .filter((c) => c.trim().length > 0)
    .sort((a, b) => b.length - a.length)
    .map((c) => escapeRegex(c));
  const structural = ["\\bto\\b", "\\bin\\b", "->", "=>", "=", "\\s+"];
  cachedConnectorKey = key;
  cachedConnectorPattern = `(?:${[...escaped, ...structural].join("|")})`;
  return cachedConnectorPattern;
}

const POLITE_PREFIX_RE =
  /^(?:请问|帮我算一下|帮我算下|帮我换算一下|帮我换算|算一下|算下|换算一下)\s*/;
const TRAILING_PARTICLE_RE = /(?:左右)?[吗呢呀啊？?！!]+$|左右$/;

function cleanColloquialQuery(raw: string): string {
  let s = raw.trim();
  s = s.replace(POLITE_PREFIX_RE, "");
  s = s.replace(TRAILING_PARTICLE_RE, "");
  return s.trim();
}

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_MAP: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
};

const CN_NUM_CHAR_PATTERN = "[零〇一二两三四五六七八九十百千万半]";
const ARABIC_NUM_PATTERN = "-?\\d+(?:\\.\\d+)?";

function parseChineseNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (s === "半") return 0.5;

  if (!/[十百千万半]/.test(s)) {
    let seq = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (!(ch in CN_DIGIT_MAP)) return null;
      seq = seq * 10 + CN_DIGIT_MAP[ch];
    }
    return Number.isFinite(seq) ? seq : null;
  }

  let total = 0;
  let current = 0;
  let lastUnit = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch in CN_DIGIT_MAP) {
      current = CN_DIGIT_MAP[ch];
    } else if (ch in CN_UNIT_MAP) {
      const unit = CN_UNIT_MAP[ch];
      if (unit === 10000) {
        total = (total + current) * unit;
      } else {
        const val = current === 0 ? 1 : current;
        total += val * unit;
      }
      current = 0;
      lastUnit = unit;
    } else if (ch === "半") {
      if (lastUnit > 1) {
        total += lastUnit / 2;
      } else {
        return null;
      }
    } else {
      return null;
    }
  }

  // Handle shorthand like 一千五 -> 1500, 两百五 -> 250, 三万五 -> 35000
  if (current > 0) {
    if (lastUnit >= 100 && s.length >= 2 && s[s.length - 2] in CN_UNIT_MAP) {
      total += current * (lastUnit / 10);
    } else {
      total += current;
    }
  }

  return Number.isFinite(total) ? total : null;
}

function parseNumericToken(raw: string, allowChinese: boolean): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  if (allowChinese) {
    return parseChineseNumber(s);
  }
  return null;
}

const LENGTH_TO_METER: Record<string, number> = {
  km: 1000,
  m: 1,
  dm: 0.1,
  cm: 0.01,
  mm: 0.001,
  um: 1e-6,
  nm: 1e-9,
  nmi: 1852,
  mi: 1609.344,
  yd: 0.9144,
  ft: 0.3048,
  in: 0.0254,
  chi: 1 / 3,
  cun: 1 / 30,
};

const MASS_TO_GRAM: Record<string, number> = {
  t: 1_000_000,
  kg: 1000,
  jin: 500,
  liang: 50,
  g: 1,
  ct: 0.2,
  mg: 0.001,
  ug: 1e-6,
  lb: 453.59237,
  oz: 28.349523125,
};

const VOLUME_TO_ML: Record<string, number> = {
  m3: 1_000_000,
  l: 1000,
  ml: 1,
  gal: 3785.411784,
  pt: 473.176473,
  floz: 29.5735295625,
  cup: 240,
  tbsp: 15,
  tsp: 5,
};

const STORAGE_TO_BYTE: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
  pb: 1024 ** 5,
};

const TIME_TO_SECOND: Record<string, number> = {
  ms: 0.001,
  s: 1,
  min: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  yr: 31536000,
};

const AREA_TO_SQM: Record<string, number> = {
  km2: 1_000_000,
  ha: 10_000,
  acre: 4046.8564224,
  mu: 2000 / 3,
  ping: 3.305785124,
  m2: 1,
  sqft: 0.09290304,
  cm2: 0.0001,
};

const SPEED_TO_MPS: Record<string, number> = {
  mps: 1,
  kmh: 1 / 3.6,
  mph: 0.44704,
  knot: 1852 / 3600,
};

const UNIT_ALIAS_ENTRIES: Array<[string, string]> = [
  ["摄氏度", "c"],
  ["华氏度", "f"],
  ["摄氏", "c"],
  ["华氏", "f"],
  ["°c", "c"],
  ["°f", "f"],
  // Area
  ["平方公里", "km2"],
  ["平方千米", "km2"],
  ["平方厘米", "cm2"],
  ["平方英尺", "sqft"],
  ["平方米", "m2"],
  ["平米", "m2"],
  ["平方", "m2"],
  ["公顷", "ha"],
  ["英亩", "acre"],
  ["sqft", "sqft"],
  ["acre", "acre"],
  ["km2", "km2"],
  ["km²", "km2"],
  ["cm2", "cm2"],
  ["cm²", "cm2"],
  ["ft2", "sqft"],
  ["ft²", "sqft"],
  ["m2", "m2"],
  ["m²", "m2"],
  ["㎡", "m2"],
  ["ha", "ha"],
  ["坪", "ping"],
  ["亩", "mu"],
  // Speed
  ["公里每小时", "kmh"],
  ["千米每小时", "kmh"],
  ["英里每小时", "mph"],
  ["米每秒", "mps"],
  ["km/h", "kmh"],
  ["kmh", "kmh"],
  ["mph", "mph"],
  ["m/s", "mps"],
  ["knot", "knot"],
  ["kn", "knot"],
  ["节", "knot"],
  // Volume
  ["立方厘米", "ml"],
  ["立方分米", "l"],
  ["立方米", "m3"],
  ["液量盎司", "floz"],
  ["fl oz", "floz"],
  ["floz", "floz"],
  ["公升", "l"],
  ["毫升", "ml"],
  ["加仑", "gal"],
  ["品脱", "pt"],
  ["汤匙", "tbsp"],
  ["茶匙", "tsp"],
  ["tbsp", "tbsp"],
  ["tsp", "tsp"],
  ["dm3", "l"],
  ["dm³", "l"],
  ["cm3", "ml"],
  ["cm³", "ml"],
  ["m3", "m3"],
  ["m³", "m3"],
  ["ml", "ml"],
  ["cc", "ml"],
  ["gal", "gal"],
  ["pt", "pt"],
  ["cup", "cup"],
  ["方", "m3"],
  // Length
  ["公里", "km"],
  ["千米", "km"],
  ["公尺", "m"],
  ["分米", "dm"],
  ["厘米", "cm"],
  ["公分", "cm"],
  ["毫米", "mm"],
  ["微米", "um"],
  ["纳米", "nm"],
  ["海里", "nmi"],
  ["英里", "mi"],
  ["英尺", "ft"],
  ["英寸", "in"],
  ["市尺", "chi"],
  ["市寸", "cun"],
  ["inches", "in"],
  ["inch", "in"],
  ["miles", "mi"],
  ["mile", "mi"],
  ["feet", "ft"],
  ["yard", "yd"],
  ["nmi", "nmi"],
  ["km", "km"],
  ["dm", "dm"],
  ["cm", "cm"],
  ["mm", "mm"],
  ["um", "um"],
  ["μm", "um"],
  ["nm", "nm"],
  ["mi", "mi"],
  ["yd", "yd"],
  ["ft", "ft"],
  ["in", "in"],
  ["吋", "in"],
  ["码", "yd"],
  // Mass
  ["公斤", "kg"],
  ["千克", "kg"],
  ["市斤", "jin"],
  ["市两", "liang"],
  ["毫克", "mg"],
  ["微克", "ug"],
  ["克拉", "ct"],
  ["盎司", "oz"],
  ["lbs", "lb"],
  ["kg", "kg"],
  ["mg", "mg"],
  ["ug", "ug"],
  ["μg", "ug"],
  ["ct", "ct"],
  ["lb", "lb"],
  ["oz", "oz"],
  // Time
  ["毫秒", "ms"],
  ["分钟", "min"],
  ["小时", "h"],
  ["星期", "w"],
  ["weeks", "w"],
  ["week", "w"],
  ["years", "yr"],
  ["year", "yr"],
  ["days", "d"],
  ["day", "d"],
  ["hrs", "h"],
  ["sec", "s"],
  ["min", "min"],
  ["ms", "ms"],
  ["hr", "h"],
  ["yr", "yr"],
  // Storage
  ["吉字节", "gb"],
  ["太字节", "tb"],
  ["bytes", "b"],
  ["byte", "b"],
  ["字节", "b"],
  ["pb", "pb"],
  ["tb", "tb"],
  ["gb", "gb"],
  ["mb", "mb"],
  ["kb", "kb"],
  ["兆", "mb"],
  // CSS
  ["rem", "rem"],
  ["px", "px"],
  // Single Chinese char & short ASCII
  ["度", "c"],
  ["米", "m"],
  ["尺", "chi"],
  ["寸", "cun"],
  ["升", "l"],
  ["杯", "cup"],
  ["吨", "t"],
  ["斤", "jin"],
  ["两", "liang"],
  ["克", "g"],
  ["磅", "lb"],
  ["秒", "s"],
  ["分", "min"],
  ["时", "h"],
  ["天", "d"],
  ["日", "d"],
  ["周", "w"],
  ["年", "yr"],
  ["m", "m"],
  ["g", "g"],
  ["c", "c"],
  ["f", "f"],
  ["b", "b"],
  ["l", "l"],
  ["s", "s"],
  ["h", "h"],
  ["d", "d"],
  ["t", "t"],
  ["w", "w"],
];

const UNIT_ALIAS_MAP = new Map<string, string>(
  UNIT_ALIAS_ENTRIES.map(([k, v]) => [k.toLowerCase(), v])
);

const UNIT_ALIAS_PATTERN = [...UNIT_ALIAS_ENTRIES]
  .sort((a, b) => b[0].length - a[0].length)
  .map(([alias]) => escapeRegex(alias))
  .join("|");

// Single-unit shorthand excludes single-letter ASCII units (d/g/m/b/l/s/h/t/w)
// and ambiguous single-char Chinese units to avoid hijacking searches like "3d", "5g", "2b", "10分", "3年".
const AMBIGUOUS_SINGLE_ZH = new Set(["方", "节", "分", "时", "秒", "日", "年", "周"]);
const SINGLE_UNIT_ALIASES = UNIT_ALIAS_ENTRIES.filter(
  ([alias]) =>
    !AMBIGUOUS_SINGLE_ZH.has(alias) &&
    (alias.length > 1 || /[^\x00-\x7F]/.test(alias))
);
const SINGLE_UNIT_PATTERN = [...SINGLE_UNIT_ALIASES]
  .sort((a, b) => b[0].length - a[0].length)
  .map(([alias]) => escapeRegex(alias))
  .join("|");

const SINGLE_UNIT_DEFAULT_TARGET: Record<string, string> = {
  px: "rem",
  rem: "px",
  c: "f",
  f: "c",
  lb: "kg",
  kg: "jin",
  jin: "kg",
  liang: "g",
  g: "oz",
  mg: "g",
  ug: "mg",
  ct: "g",
  oz: "g",
  t: "kg",
  nmi: "km",
  mi: "km",
  km: "mi",
  yd: "m",
  ft: "m",
  in: "cm",
  m: "ft",
  dm: "cm",
  cm: "in",
  mm: "cm",
  um: "mm",
  nm: "um",
  chi: "m",
  cun: "cm",
  ml: "l",
  l: "ml",
  m3: "l",
  gal: "l",
  pt: "ml",
  floz: "ml",
  cup: "ml",
  tbsp: "ml",
  tsp: "ml",
  pb: "tb",
  tb: "gb",
  gb: "mb",
  mb: "gb",
  kb: "mb",
  yr: "d",
  w: "d",
  d: "h",
  h: "min",
  min: "h",
  s: "min",
  ms: "s",
  km2: "ha",
  ha: "mu",
  acre: "mu",
  mu: "m2",
  ping: "m2",
  m2: "sqft",
  sqft: "m2",
  cm2: "m2",
  kmh: "mph",
  mph: "kmh",
  mps: "kmh",
  knot: "kmh",
};

const UNIT_DISPLAY_LABEL: Record<string, string> = {
  km: "km",
  m: "m",
  dm: "dm",
  cm: "cm",
  mm: "mm",
  um: "μm",
  nm: "nm",
  nmi: "nmi",
  mi: "mi",
  yd: "yd",
  ft: "ft",
  in: "in",
  chi: "尺",
  cun: "寸",
  t: "t",
  kg: "kg",
  jin: "斤",
  liang: "两",
  g: "g",
  ct: "ct",
  mg: "mg",
  ug: "μg",
  lb: "lb",
  oz: "oz",
  m3: "m³",
  l: "L",
  ml: "mL",
  gal: "gal",
  pt: "pt",
  floz: "fl oz",
  cup: "杯",
  tbsp: "汤匙",
  tsp: "茶匙",
  ms: "ms",
  s: "s",
  min: "min",
  h: "h",
  d: "d",
  w: "周",
  yr: "年",
  km2: "km²",
  ha: "公顷",
  acre: "英亩",
  mu: "亩",
  ping: "坪",
  m2: "m²",
  sqft: "ft²",
  cm2: "cm²",
  mps: "m/s",
  kmh: "km/h",
  mph: "mph",
  knot: "节",
};

function formatSmallValue(n: number): string {
  if (n === 0 || !Number.isFinite(n)) return "0";
  if (Math.abs(n) < 1e-6) {
    const exp = Number(n.toPrecision(6));
    return Object.is(exp, -0) ? "0" : String(exp);
  }
  const fixed = Number(n.toPrecision(4));
  return Object.is(fixed, -0) ? "0" : String(fixed);
}

function formatNumber(n: number, maxDecimals = 4): string {
  if (!Number.isFinite(n) || n === 0) return "0";
  if (Math.abs(n) < 0.01) {
    return formatSmallValue(n);
  }
  const rounded = Number(n.toFixed(maxDecimals));
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return String(safe);
}

function formatCurrencyValue(n: number, code: string): string {
  if (!Number.isFinite(n) || n === 0) {
    const dec = code === "JPY" || code === "KRW" ? 0 : 2;
    return (0).toFixed(dec);
  }
  if (Math.abs(n) < 0.01) {
    return formatSmallValue(n);
  }
  const decimals = code === "JPY" || code === "KRW" ? 0 : 2;
  return n.toFixed(decimals);
}

function formatLocalDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(
    d.getDate()
  )} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatHHmm(ts: number): string {
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function normalizeCurrencyToken(raw: string): string | null {
  return CURRENCY_ALIAS_MAP.get(raw.trim().toLowerCase()) ?? null;
}

function lookupLiveRate(
  code: string,
  fxRates: FxRatesPayload | null | undefined
): number | null {
  if (!fxRates || !fxRates.rates) return null;
  const base = (fxRates.base || "USD").toUpperCase();
  const direct = fxRates.rates[code] ?? fxRates.rates[code.toLowerCase()];
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  if (code === base) return 1;
  return null;
}

function tryCurrency(
  trimmed: string,
  connectorPattern: string,
  defaultTargetCurrency: string,
  enableLiveFx: boolean,
  fxRates?: FxRatesPayload | null
): QuickToolResult | null {
  let amount: number | null = null;
  let from: string | null = null;
  let to: string | null = null;

  const leadingRegex = new RegExp(
    `^(${LEADING_SYMBOL_PATTERN})\\s*(${ARABIC_NUM_PATTERN})(?:\\s*${connectorPattern}\\s*(${CURRENCY_ALIAS_PATTERN})|\\s*(?:值多少钱|值多少|多少钱))?$`,
    "i"
  );
  const leadingMatch = trimmed.match(leadingRegex);
  if (leadingMatch) {
    amount = parseNumericToken(leadingMatch[2], false);
    from = normalizeCurrencyToken(leadingMatch[1]);
    to = leadingMatch[3] ? normalizeCurrencyToken(leadingMatch[3]) : null;
  }

  if (from === null) {
    const howMuchRegex = new RegExp(
      `^(${ARABIC_NUM_PATTERN}|${CN_NUM_CHAR_PATTERN}+)\\s*(${CURRENCY_ALIAS_PATTERN})\\s*(?:值多少钱|值多少|多少钱)$`,
      "i"
    );
    const howMuch = trimmed.match(howMuchRegex);
    if (howMuch) {
      amount = parseNumericToken(howMuch[1], true);
      from = normalizeCurrencyToken(howMuch[2]);
    }
  }

  if (from === null) {
    const twoPartRegex = new RegExp(
      `^(${ARABIC_NUM_PATTERN}|${CN_NUM_CHAR_PATTERN}+)\\s*(${CURRENCY_ALIAS_PATTERN})\\s*${connectorPattern}\\s*(${CURRENCY_ALIAS_PATTERN})$`,
      "i"
    );
    const twoPart = trimmed.match(twoPartRegex);
    if (twoPart) {
      amount = parseNumericToken(twoPart[1], true);
      from = normalizeCurrencyToken(twoPart[2]);
      to = normalizeCurrencyToken(twoPart[3]);
    } else {
      const onePartRegex = new RegExp(
        `^(${ARABIC_NUM_PATTERN}|${CN_NUM_CHAR_PATTERN}+)\\s*(${CURRENCY_ALIAS_PATTERN})$`,
        "i"
      );
      const onePart = trimmed.match(onePartRegex);
      if (onePart) {
        amount = parseNumericToken(onePart[1], true);
        from = normalizeCurrencyToken(onePart[2]);
      }
    }
  }

  if (amount === null || !Number.isFinite(amount) || !from) return null;

  const normalizedDefaultTarget = defaultTargetCurrency.trim().toUpperCase();
  const defaultTarget =
    normalizedDefaultTarget && normalizedDefaultTarget in CURRENCY_USD_RATE
      ? normalizedDefaultTarget
      : "CNY";

  const target = to ?? (from === defaultTarget ? "USD" : defaultTarget);

  let fromRate = enableLiveFx ? lookupLiveRate(from, fxRates) : null;
  let toRate = enableLiveFx ? lookupLiveRate(target, fxRates) : null;
  const usingLive = fromRate !== null && toRate !== null && fxRates !== null && fxRates !== undefined;

  if (!usingLive) {
    fromRate = CURRENCY_USD_RATE[from] ?? null;
    toRate = CURRENCY_USD_RATE[target] ?? null;
  }

  if (!fromRate || !toRate) return null;

  const converted = (amount / fromRate) * toRate;
  const formatted = formatCurrencyValue(converted, target);
  const symbol = CURRENCY_SYMBOL[target] ?? "";
  const unitRateVal = toRate / fromRate;
  const unitRateStr =
    unitRateVal > 0 && unitRateVal < 0.01
      ? formatSmallValue(unitRateVal)
      : unitRateVal.toFixed(4);

  const badgeText = usingLive
    ? `实时汇率 · ${fxRates.source} · ${formatHHmm(fxRates.updatedAt)}`
    : "离线参考汇率";
  const shortBadge = usingLive ? "实时汇率" : "离线汇率";

  const drawerTitle = usingLive
    ? `更多币种换算 · ${fxRates.source} · ${formatHHmm(fxRates.updatedAt)}`
    : "更多币种换算 · 离线参考汇率";

  const drawerItems: QuickToolDrawerEntry[] = [];
  for (const code of POPULAR_FX_TARGETS) {
    if (drawerItems.length >= 6) break;
    if (code === from || code === target) continue;
    const rate = usingLive
      ? lookupLiveRate(code, fxRates)
      : CURRENCY_USD_RATE[code] ?? null;
    if (!rate) continue;
    const val = (amount / fromRate) * rate;
    const valStr = formatCurrencyValue(val, code);
    const sym = CURRENCY_SYMBOL[code] ?? "";
    const rawUnitRate = rate / fromRate;
    const unitRate =
      rawUnitRate > 0 && rawUnitRate < 0.01
        ? formatSmallValue(rawUnitRate)
        : rawUnitRate.toFixed(4);
    drawerItems.push({
      id: `fx:${from}:${code}`,
      label: `${code} · ${CURRENCY_LABEL_ZH[code] ?? code}`,
      value: `${sym}${valStr}`,
      copyValue: valStr,
      meta: `1 ${from} ≈ ${unitRate}`,
    });
  }

  return {
    kind: "currency",
    badgeText,
    shortBadge,
    expression: `${amount} ${from} → ${target}`,
    primaryText: `${symbol}${formatted} ${target}`,
    rawValue: formatted,
    secondaryText: `1 ${from} ≈ ${unitRateStr} ${target}`,
    drawerTitle,
    drawerItems,
  };
}

interface LinearUnitDimension {
  factors: Record<string, number>;
  badgeText: string;
  drawerTitle: string;
  drawerIdPrefix: string;
  drawerUnits: readonly string[];
  formatLabel: (unit: string) => string;
  secondaryText?: string;
}

const LINEAR_UNIT_DIMENSIONS: Record<
  "storage" | "length" | "mass" | "volume" | "area" | "speed" | "time",
  LinearUnitDimension
> = {
  storage: {
    factors: STORAGE_TO_BYTE,
    badgeText: "存储换算",
    drawerTitle: "同维度存储单位对照",
    drawerIdPrefix: "storage",
    drawerUnits: ["b", "kb", "mb", "gb", "tb", "pb"],
    formatLabel: (u) => u.toUpperCase(),
    secondaryText: "1024 进制",
  },
  length: {
    factors: LENGTH_TO_METER,
    badgeText: "长度换算",
    drawerTitle: "同维度长度对照",
    drawerIdPrefix: "len",
    drawerUnits: ["km", "m", "cm", "mm", "ft", "in", "mi"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
  mass: {
    factors: MASS_TO_GRAM,
    badgeText: "重量换算",
    drawerTitle: "同维度重量对照",
    drawerIdPrefix: "mass",
    drawerUnits: ["kg", "g", "jin", "liang", "lb", "oz", "mg"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
  volume: {
    factors: VOLUME_TO_ML,
    badgeText: "容积换算",
    drawerTitle: "同维度容积对照",
    drawerIdPrefix: "vol",
    drawerUnits: ["ml", "l", "m3", "gal", "pt", "floz", "cup"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
  area: {
    factors: AREA_TO_SQM,
    badgeText: "面积换算",
    drawerTitle: "同维度面积对照",
    drawerIdPrefix: "area",
    drawerUnits: ["m2", "sqft", "ping", "mu", "ha", "km2", "acre"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
  speed: {
    factors: SPEED_TO_MPS,
    badgeText: "速度换算",
    drawerTitle: "同维度速度对照",
    drawerIdPrefix: "speed",
    drawerUnits: ["kmh", "mps", "mph", "knot"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
  time: {
    factors: TIME_TO_SECOND,
    badgeText: "时间换算",
    drawerTitle: "同维度时间对照",
    drawerIdPrefix: "time",
    drawerUnits: ["ms", "s", "min", "h", "d", "w", "yr"],
    formatLabel: (u) => UNIT_DISPLAY_LABEL[u] ?? u,
  },
};

const LIQUID_DENSITIES: ReadonlyArray<{ id: string; label: string; density: number }> = [
  { id: "water", label: "纯水（1.00 g/mL）", density: 1.0 },
  { id: "milk", label: "牛奶（≈1.03 g/mL）", density: 1.03 },
  { id: "oil", label: "食用油（≈0.92 g/mL）", density: 0.92 },
  { id: "honey", label: "蜂蜜（≈1.42 g/mL）", density: 1.42 },
];

function convertVolumeMassEstimate(
  value: number,
  from: string,
  to: string
): QuickToolResult {
  const fromIsVol = from in VOLUME_TO_ML;
  const fromLabel = UNIT_DISPLAY_LABEL[from] ?? from;
  const toLabel = UNIT_DISPLAY_LABEL[to] ?? to;
  const waterOut = fromIsVol
    ? (value * VOLUME_TO_ML[from] * 1.0) / MASS_TO_GRAM[to]
    : (value * MASS_TO_GRAM[from]) / 1.0 / VOLUME_TO_ML[to];
  const clean = formatNumber(waterOut, 4);

  const drawerItems: QuickToolDrawerEntry[] = LIQUID_DENSITIES.map((liq) => {
    const out = fromIsVol
      ? (value * VOLUME_TO_ML[from] * liq.density) / MASS_TO_GRAM[to]
      : (value * MASS_TO_GRAM[from]) / liq.density / VOLUME_TO_ML[to];
    const v = formatNumber(out, 4);
    return {
      id: `volmass:${liq.id}`,
      label: liq.label,
      value: `${v} ${toLabel}`,
      copyValue: v,
    };
  });

  return {
    kind: "unit",
    badgeText: "容积·重量估算",
    shortBadge: "容量估算",
    expression: `${value} ${fromLabel} → ${toLabel}`,
    primaryText: `${clean} ${toLabel}`,
    rawValue: clean,
    secondaryText: "按纯水密度估算 (1 mL ≈ 1 g)",
    drawerTitle: "常见液体密度对照",
    drawerItems,
  };
}

function convertLinearUnit(
  value: number,
  from: string,
  to: string,
  dim: LinearUnitDimension
): QuickToolResult {
  const baseValue = value * dim.factors[from];
  const out = baseValue / dim.factors[to];
  const clean = formatNumber(out, 4);
  const fromLabel = dim.formatLabel(from);
  const toLabel = dim.formatLabel(to);
  const drawerItems: QuickToolDrawerEntry[] = dim.drawerUnits
    .filter((u) => u !== to)
    .slice(0, 6)
    .map((u) => {
      const v = formatNumber(baseValue / dim.factors[u], 4);
      const lbl = dim.formatLabel(u);
      return {
        id: `${dim.drawerIdPrefix}:${u}`,
        label: lbl,
        value: `${v} ${lbl}`,
        copyValue: v,
      };
    });

  return {
    kind: "unit",
    badgeText: dim.badgeText,
    shortBadge: dim.badgeText,
    expression: `${value} ${fromLabel} → ${toLabel}`,
    primaryText: `${clean} ${toLabel}`,
    rawValue: clean,
    secondaryText: dim.secondaryText ?? `${fromLabel} 转 ${toLabel}`,
    drawerTitle: dim.drawerTitle,
    drawerItems,
  };
}

function tryUnits(
  trimmed: string,
  connectorPattern: string,
  basePx: number
): QuickToolResult | null {
  const twoPart = trimmed.match(
    new RegExp(
      `^(${ARABIC_NUM_PATTERN}|${CN_NUM_CHAR_PATTERN}+)\\s*(${UNIT_ALIAS_PATTERN})\\s*${connectorPattern}\\s*(${UNIT_ALIAS_PATTERN})$`,
      "i"
    )
  );
  const singleShorthand = !twoPart
    ? trimmed.match(
        new RegExp(`^(${ARABIC_NUM_PATTERN})\\s*(${SINGLE_UNIT_PATTERN})$`, "i")
      )
    : null;

  const match = twoPart ?? singleShorthand;
  if (!match) return null;

  const value = parseNumericToken(match[1], Boolean(twoPart));
  if (value === null || !Number.isFinite(value)) return null;

  const rawFrom = match[2].trim().toLowerCase();
  const rawTo = twoPart ? match[3].trim().toLowerCase() : "";
  const from = UNIT_ALIAS_MAP.get(rawFrom) ?? rawFrom;
  const to = twoPart
    ? UNIT_ALIAS_MAP.get(rawTo) ?? rawTo
    : SINGLE_UNIT_DEFAULT_TARGET[from];
  if (!to) return null;

  // 1. px <-> rem
  if ((from === "px" || from === "rem") && (to === "px" || to === "rem")) {
    const safeBase = basePx > 0 ? basePx : 16;
    const out =
      from === to
        ? value
        : from === "px"
        ? value / safeBase
        : value * safeBase;
    const clean = formatNumber(out, 4);
    const pxVal = from === "px" ? value : value * safeBase;
    const drawerItems: QuickToolDrawerEntry[] = [14, 16, 18, 20].map((b) => {
      const remVal = formatNumber(pxVal / b, 4);
      return {
        id: `pxrem:${b}`,
        label: `基准 ${b}px`,
        value: `${remVal} rem`,
        copyValue: `${remVal}rem`,
        meta: b === safeBase ? "当前基准" : `${formatNumber(pxVal, 2)}px`,
      };
    });
    return {
      kind: "unit",
      badgeText: "单位换算",
      shortBadge: "单位换算",
      expression: `${value}${from} → ${to}`,
      primaryText: `${clean} ${to}`,
      rawValue: `${clean}${to}`,
      secondaryText: `基准 1rem = ${safeBase}px`,
      drawerTitle: "常见基准字号对照",
      drawerItems,
    };
  }

  // 2. Temperature c <-> f
  if ((from === "c" || from === "f") && (to === "c" || to === "f")) {
    const out =
      from === to
        ? value
        : from === "c"
        ? (value * 9) / 5 + 32
        : ((value - 32) * 5) / 9;
    const clean = formatNumber(out, 2);
    const labelUnit = to === "c" ? "°C" : "°F";
    const cVal = from === "c" ? value : ((value - 32) * 5) / 9;
    const fVal = from === "f" ? value : (value * 9) / 5 + 32;
    const kVal = cVal + 273.15;
    const drawerItems: QuickToolDrawerEntry[] = [
      {
        id: "temp:c",
        label: "摄氏度 (°C)",
        value: `${formatNumber(cVal, 2)} °C`,
        copyValue: formatNumber(cVal, 2),
      },
      {
        id: "temp:f",
        label: "华氏度 (°F)",
        value: `${formatNumber(fVal, 2)} °F`,
        copyValue: formatNumber(fVal, 2),
      },
      {
        id: "temp:k",
        label: "开尔文 (K)",
        value: `${formatNumber(kVal, 2)} K`,
        copyValue: formatNumber(kVal, 2),
      },
    ];
    return {
      kind: "unit",
      badgeText: "温度换算",
      shortBadge: "温度换算",
      expression: `${value}°${from.toUpperCase()} → ${labelUnit}`,
      primaryText: `${clean} ${labelUnit}`,
      rawValue: clean,
      secondaryText: "摄氏度 / 华氏度",
      drawerTitle: "同维度温度对照",
      drawerItems,
    };
  }

  // 3. Storage (1024-base): only treat literal ASCII "g"/"m" as GB/MB when paired with a storage unit
  const storageAliases = new Set(["b", "kb", "mb", "gb", "tb", "pb"]);
  const isStorageOrColloquial = (norm: string, rawToken: string): boolean => {
    if (storageAliases.has(norm)) return true;
    return (norm === "g" || norm === "m") && (rawToken === "g" || rawToken === "m");
  };
  if (
    (storageAliases.has(from) || storageAliases.has(to)) &&
    isStorageOrColloquial(from, rawFrom) &&
    isStorageOrColloquial(to, rawTo)
  ) {
    const normFrom = from === "g" ? "gb" : from === "m" ? "mb" : from;
    const normTo = to === "g" ? "gb" : to === "m" ? "mb" : to;
    return convertLinearUnit(
      value,
      normFrom,
      normTo,
      LINEAR_UNIT_DIMENSIONS.storage
    );
  }

  // 4-9. Length / Mass / Volume / Area / Speed / Time
  for (const dim of [
    LINEAR_UNIT_DIMENSIONS.length,
    LINEAR_UNIT_DIMENSIONS.mass,
    LINEAR_UNIT_DIMENSIONS.volume,
    LINEAR_UNIT_DIMENSIONS.area,
    LINEAR_UNIT_DIMENSIONS.speed,
    LINEAR_UNIT_DIMENSIONS.time,
  ]) {
    if (from in dim.factors && to in dim.factors) {
      return convertLinearUnit(value, from, to, dim);
    }
  }

  // 8. Everyday volume <-> mass estimate (water density 1 mL ≈ 1 g)
  if (
    (from in VOLUME_TO_ML && to in MASS_TO_GRAM) ||
    (from in MASS_TO_GRAM && to in VOLUME_TO_ML)
  ) {
    return convertVolumeMassEstimate(value, from, to);
  }

  return null;
}

function buildTimestampDrawer(ms: number): QuickToolDrawerEntry[] {
  const sec = String(Math.floor(ms / 1000));
  const msStr = String(ms);
  const localFull = formatLocalDateTime(ms);
  const localDate = localFull.slice(0, 10);
  const iso = new Date(ms).toISOString();
  return [
    { id: "ts:sec", label: "秒级时间戳", value: sec, copyValue: sec },
    { id: "ts:ms", label: "毫秒时间戳", value: msStr, copyValue: msStr },
    { id: "ts:local", label: "本地时间", value: localFull, copyValue: localFull },
    { id: "ts:iso", label: "ISO 8601 (UTC)", value: iso, copyValue: iso },
    { id: "ts:date", label: "本地日期", value: localDate, copyValue: localDate },
  ];
}

function tryTimestamp(trimmed: string): QuickToolResult | null {
  const lower = trimmed.toLowerCase();
  if (
    lower === "now" ||
    lower === "ts" ||
    trimmed === "现在" ||
    trimmed === "时间戳" ||
    trimmed === "现在时间戳"
  ) {
    const nowMs = Date.now();
    const sec = Math.floor(nowMs / 1000);
    const formatted = formatLocalDateTime(nowMs);
    return {
      kind: "timestamp",
      badgeText: "时间戳",
      shortBadge: "时间戳",
      expression: trimmed,
      primaryText: String(sec),
      rawValue: String(sec),
      secondaryText: formatted,
      drawerTitle: "时间格式对照",
      drawerItems: buildTimestampDrawer(nowMs),
    };
  }

  if (/^\d{10}$/.test(trimmed)) {
    const sec = Number(trimmed);
    const ms = sec * 1000;
    const formatted = formatLocalDateTime(ms);
    return {
      kind: "timestamp",
      badgeText: "时间戳",
      shortBadge: "时间戳",
      expression: `${trimmed} (秒)`,
      primaryText: formatted,
      rawValue: formatted,
      secondaryText: `毫秒 ${ms}`,
      drawerTitle: "时间格式对照",
      drawerItems: buildTimestampDrawer(ms),
    };
  }

  if (/^\d{13}$/.test(trimmed)) {
    const ms = Number(trimmed);
    const formatted = formatLocalDateTime(ms);
    return {
      kind: "timestamp",
      badgeText: "时间戳",
      shortBadge: "时间戳",
      expression: `${trimmed} (毫秒)`,
      primaryText: formatted,
      rawValue: formatted,
      secondaryText: `秒级 ${Math.floor(ms / 1000)}`,
      drawerTitle: "时间格式对照",
      drawerItems: buildTimestampDrawer(ms),
    };
  }

  return null;
}

function toHex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp >= 0 && hp < 1) {
    [r1, g1, b1] = [c, x, 0];
  } else if (hp < 2) {
    [r1, g1, b1] = [x, c, 0];
  } else if (hp < 3) {
    [r1, g1, b1] = [0, c, x];
  } else if (hp < 4) {
    [r1, g1, b1] = [0, x, c];
  } else if (hp < 5) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }
  const m = ln - c / 2;
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function buildColorResult(
  r: number,
  g: number,
  b: number,
  alpha: number | null,
  expression: string,
  primaryText: string,
  secondaryText: string,
  copyColorFormat: string
): QuickToolResult {
  const hexNormalized = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
  const hexWithAlpha =
    alpha !== null && alpha < 1
      ? `${hexNormalized}${toHex2(alpha * 255)}`
      : hexNormalized;
  const rgbText = `rgb(${r}, ${g}, ${b})`;
  const alphaValue = alpha === null ? 1 : Number(alpha.toFixed(3));
  const rgbaText = `rgba(${r}, ${g}, ${b}, ${alphaValue})`;
  const [h, s, l] = rgbToHsl(r, g, b);
  const hslText = `hsl(${h}, ${s}%, ${l}%)`;

  const rawValue =
    copyColorFormat === "hsl"
      ? hslText
      : copyColorFormat === "rgb"
      ? alpha !== null && alpha < 1
        ? rgbaText
        : rgbText
      : hexWithAlpha;

  return {
    kind: "color",
    badgeText: "色值转换",
    shortBadge: "色值转换",
    expression,
    primaryText,
    rawValue,
    secondaryText,
    drawerTitle: "色值格式对照",
    drawerItems: [
      { id: "color:hex", label: "HEX", value: hexWithAlpha, copyValue: hexWithAlpha, swatchColor: hexNormalized },
      { id: "color:rgb", label: "RGB", value: rgbText, copyValue: rgbText, swatchColor: hexNormalized },
      { id: "color:hsl", label: "HSL", value: hslText, copyValue: hslText, swatchColor: hexNormalized },
      { id: "color:rgba", label: "RGBA", value: rgbaText, copyValue: rgbaText, swatchColor: hexNormalized },
    ],
  };
}

function tryColor(
  trimmed: string,
  copyColorFormat: string
): QuickToolResult | null {
  const hexMatch = trimmed.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (hexMatch) {
    const hexRaw = hexMatch[1];
    const hexFull =
      hexRaw.length === 3
        ? hexRaw
            .split("")
            .map((c) => c + c)
            .join("")
        : hexRaw;

    const r = parseInt(hexFull.slice(0, 2), 16);
    const g = parseInt(hexFull.slice(2, 4), 16);
    const b = parseInt(hexFull.slice(4, 6), 16);
    const hexNormalized = `#${hexFull.toLowerCase()}`;
    const rgbText = `rgb(${r}, ${g}, ${b})`;
    const [h, s, l] = rgbToHsl(r, g, b);
    const hslText = `hsl(${h}, ${s}%, ${l}%)`;

    return buildColorResult(
      r,
      g,
      b,
      null,
      hexNormalized,
      rgbText,
      hslText,
      copyColorFormat
    );
  }

  const rgbMatch = trimmed.match(
    /^(rgba?)\(\s*(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})(?:\s*(?:,|\/)\s*(0|1|0?\.\d+|1\.0+))?\s*\)$/i
  );
  if (rgbMatch) {
    const fn = rgbMatch[1].toLowerCase();
    const hasAlpha = rgbMatch[5] !== undefined;
    if (fn === "rgba" && !hasAlpha) return null;
    const r = Number(rgbMatch[2]);
    const g = Number(rgbMatch[3]);
    const b = Number(rgbMatch[4]);
    const alpha = hasAlpha ? Number(rgbMatch[5]) : null;
    if (
      r < 0 || r > 255 ||
      g < 0 || g > 255 ||
      b < 0 || b > 255 ||
      (alpha !== null && (!Number.isFinite(alpha) || alpha < 0 || alpha > 1))
    ) {
      return null;
    }
    const hexNormalized = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
    const [h, s, l] = rgbToHsl(r, g, b);
    const hslText = `hsl(${h}, ${s}%, ${l}%)`;
    const alphaNorm = alpha === null ? 1 : Number(alpha.toFixed(3));
    const rgbaText = `rgba(${r}, ${g}, ${b}, ${alphaNorm})`;
    const secondaryText =
      alpha !== null && alpha < 1 ? `${rgbaText} · ${hslText}` : hslText;
    const expr =
      alpha !== null
        ? `rgba(${r}, ${g}, ${b}, ${alphaNorm})`
        : `rgb(${r}, ${g}, ${b})`;

    return buildColorResult(
      r,
      g,
      b,
      alpha,
      expr,
      hexNormalized,
      secondaryText,
      copyColorFormat
    );
  }

  const hslMatch = trimmed.match(
    /^hsl\(\s*(\d{1,3}(?:\.\d+)?)\s*(?:,\s*|\s+)(\d{1,3}(?:\.\d+)?)%\s*(?:,\s*|\s+)(\d{1,3}(?:\.\d+)?)%\s*\)$/i
  );
  if (hslMatch) {
    const h = Number(hslMatch[1]);
    const s = Number(hslMatch[2]);
    const l = Number(hslMatch[3]);
    if (h < 0 || h > 360 || s < 0 || s > 100 || l < 0 || l > 100) {
      return null;
    }
    const [r, g, b] = hslToRgb(h, s, l);
    const hexNormalized = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
    const rgbText = `rgb(${r}, ${g}, ${b})`;
    const hslText = `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`;
    return buildColorResult(
      r,
      g,
      b,
      null,
      hslText,
      hexNormalized,
      rgbText,
      copyColorFormat
    );
  }

  return null;
}

function buildRadixDrawer(val: number): QuickToolDrawerEntry[] {
  const dec = String(val);
  const hex = `0x${val.toString(16).toUpperCase()}`;
  const bin = `0b${val.toString(2)}`;
  const oct = `0o${val.toString(8)}`;
  return [
    { id: "radix:dec", label: "十进制 (DEC)", value: dec, copyValue: dec },
    { id: "radix:hex", label: "十六进制 (HEX)", value: hex, copyValue: hex },
    { id: "radix:bin", label: "二进制 (BIN)", value: bin, copyValue: bin },
    { id: "radix:oct", label: "八进制 (OCT)", value: oct, copyValue: oct },
  ];
}

function tryRadix(
  trimmed: string,
  connectorPattern: string
): QuickToolResult | null {
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed)) {
    const val = parseInt(trimmed.slice(2), 16);
    if (!Number.isSafeInteger(val)) return null;
    const dec = String(val);
    const bin = `0b${val.toString(2)}`;
    return {
      kind: "radix",
      badgeText: "进制转换",
      shortBadge: "进制转换",
      expression: trimmed.toLowerCase(),
      primaryText: dec,
      rawValue: dec,
      secondaryText: bin,
      drawerTitle: "常用进制对照",
      drawerItems: buildRadixDrawer(val),
    };
  }

  if (/^0b[01]+$/i.test(trimmed)) {
    const val = parseInt(trimmed.slice(2), 2);
    if (!Number.isSafeInteger(val)) return null;
    const dec = String(val);
    const hex = `0x${val.toString(16).toUpperCase()}`;
    return {
      kind: "radix",
      badgeText: "进制转换",
      shortBadge: "进制转换",
      expression: trimmed.toLowerCase(),
      primaryText: dec,
      rawValue: dec,
      secondaryText: hex,
      drawerTitle: "常用进制对照",
      drawerItems: buildRadixDrawer(val),
    };
  }

  if (/^0o[0-7]+$/i.test(trimmed)) {
    const val = parseInt(trimmed.slice(2), 8);
    if (!Number.isSafeInteger(val)) return null;
    const dec = String(val);
    const hex = `0x${val.toString(16).toUpperCase()}`;
    return {
      kind: "radix",
      badgeText: "进制转换",
      shortBadge: "进制转换",
      expression: trimmed.toLowerCase(),
      primaryText: dec,
      rawValue: dec,
      secondaryText: hex,
      drawerTitle: "常用进制对照",
      drawerItems: buildRadixDrawer(val),
    };
  }

  if (/^(?:2|8|10|16)进制$/.test(trimmed)) {
    return null;
  }

  const decToRadixRe = new RegExp(
    `^(\\d+)\\s*(?:${connectorPattern}\\s*)?(十六进制|16进制|hex|二进制|2进制|bin|binary|八进制|8进制|oct|octal)$`,
    "i"
  );
  const decToGenericRadixRe = new RegExp(
    `^(\\d+)\\s*${connectorPattern}\\s*进制$`,
    "i"
  );
  const decMatch =
    trimmed.match(decToRadixRe) || trimmed.match(decToGenericRadixRe);
  if (decMatch) {
    const val = Number(decMatch[1]);
    if (!Number.isSafeInteger(val) || val < 0) return null;
    const targetToken = (decMatch[2] ?? "十六进制").toLowerCase();
    const hex = `0x${val.toString(16).toUpperCase()}`;
    const bin = `0b${val.toString(2)}`;
    const oct = `0o${val.toString(8)}`;

    if (targetToken === "二进制" || targetToken === "2进制" || targetToken === "bin" || targetToken === "binary") {
      return {
        kind: "radix",
        badgeText: "进制转换",
        shortBadge: "进制转换",
        expression: `${val} → 二进制`,
        primaryText: bin,
        rawValue: bin,
        secondaryText: hex,
        drawerTitle: "常用进制对照",
        drawerItems: buildRadixDrawer(val),
      };
    }

    if (targetToken === "八进制" || targetToken === "8进制" || targetToken === "oct" || targetToken === "octal") {
      return {
        kind: "radix",
        badgeText: "进制转换",
        shortBadge: "进制转换",
        expression: `${val} → 八进制`,
        primaryText: oct,
        rawValue: oct,
        secondaryText: hex,
        drawerTitle: "常用进制对照",
        drawerItems: buildRadixDrawer(val),
      };
    }

    return {
      kind: "radix",
      badgeText: "进制转换",
      shortBadge: "进制转换",
      expression: `${val} → 十六进制`,
      primaryText: hex,
      rawValue: hex,
      secondaryText: bin,
      drawerTitle: "常用进制对照",
      drawerItems: buildRadixDrawer(val),
    };
  }

  return null;
}

export interface QuickToolGuideGroup {
  id: "fx" | "unit" | "color" | "radix" | "timestamp";
  title: string;
  desc: string;
  examples: string[];
}

export const QUICK_TOOLS_GUIDE_GROUPS: readonly QuickToolGuideGroup[] = [
  {
    id: "fx",
    title: "汇率换算",
    desc: "支持口语表达与货币符号，按 ↓ 展开常用币种对照",
    examples: ["100美元换人民币", "$100", "500块是多少日元"],
  },
  {
    id: "unit",
    title: "单位换算",
    desc: "支持重量、长度、温度、面积、速度、容积、存储与 px/rem，按 ↓ 展开同维度对照",
    examples: ["100公斤换多少克", "2.5磅", "35毫升可以换多少克", "180cm", "37度转华氏", "10坪是多少平米", "2.5GB", "24px"],
  },
  {
    id: "color",
    title: "色值转换",
    desc: "直接输入 HEX、RGB、RGBA 或 HSL，按 ↓ 展开四格式对照并预览色块",
    examples: ["#38bdf8", "rgb(56, 189, 248)", "rgba(56, 189, 248, 0.5)", "hsl(198, 93%, 60%)"],
  },
  {
    id: "radix",
    title: "进制转换",
    desc: "输入 0x/0b/0o 前缀或十进制加目标进制，按 ↓ 展开十/十六/二/八进制对照",
    examples: ["0xff", "0b1010", "0o755", "255 转16进制", "255 转二进制"],
  },
  {
    id: "timestamp",
    title: "时间戳",
    desc: "输入 10/13 位数字或关键词获取本地时间，按 ↓ 展开多种时间格式对照",
    examples: ["现在时间戳", "now", "1700000000"],
  },
];

interface QuickToolExampleItem {
  query: string;
  desc: string;
  tagText: string;
}

const FX_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "100美元换人民币", desc: "口语汇率换算（支持实时牌价 / 离线参考）", tagText: "汇率示例" },
  { query: "$100", desc: "货币符号直接换算成默认目标币种", tagText: "汇率示例" },
  { query: "500块是多少日元", desc: "中文口语金额与币种互转", tagText: "汇率示例" },
  { query: "100公斤换多少克", desc: "中文市制与公制重量互转", tagText: "单位示例" },
  { query: "35毫升可以换多少克", desc: "日常容积与重量估算（抽屉含常见液体密度）", tagText: "单位示例" },
  { query: "#38bdf8", desc: "HEX 色值转 RGB / HSL / RGBA", tagText: "色值示例" },
  { query: "0xff", desc: "十六进制转十进制与二进制", tagText: "进制示例" },
];

const OVERVIEW_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "100美元换人民币", desc: "口语汇率换算（按 ↓ 展开更多币种）", tagText: "汇率示例" },
  { query: "100公斤换多少克", desc: "重量与市制单位互转（按 ↓ 展开对照）", tagText: "单位示例" },
  { query: "35毫升可以换多少克", desc: "容积与重量估算（抽屉含水/奶/油/蜜密度）", tagText: "单位示例" },
  { query: "2.5磅", desc: "单一常见单位自动换算成常用目标单位", tagText: "单位示例" },
  { query: "37度转华氏", desc: "温度与长度等常见物理量即时互转", tagText: "单位示例" },
  { query: "#38bdf8", desc: "HEX 色值转换（按 ↓ 展开四格式对照）", tagText: "色值示例" },
  { query: "rgb(56, 189, 248)", desc: "RGB 色值转 HEX 与 HSL", tagText: "色值示例" },
  { query: "0xff", desc: "十六进制转十进制 / 二进制 / 八进制", tagText: "进制示例" },
  { query: "255 转16进制", desc: "十进制整数转十六/二/八进制", tagText: "进制示例" },
  { query: "现在时间戳", desc: "获取当前秒级时间戳与本地时间", tagText: "时间示例" },
];

const UNIT_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "100公斤换多少克", desc: "中文市制与公制重量互转", tagText: "单位示例" },
  { query: "2.5磅", desc: "单一常见单位自动换算成常用目标单位", tagText: "单位示例" },
  { query: "35毫升可以换多少克", desc: "容积与重量估算（按 ↓ 看液体密度对照）", tagText: "单位示例" },
  { query: "180cm", desc: "长度单位简写自动换算", tagText: "单位示例" },
  { query: "37度转华氏", desc: "摄氏度 / 华氏度 / 开尔文互转", tagText: "单位示例" },
  { query: "10坪是多少平米", desc: "面积单位互转（支持坪/亩/公顷/英尺²）", tagText: "单位示例" },
  { query: "2.5GB", desc: "存储容量 1024 进制对照", tagText: "单位示例" },
  { query: "24px", desc: "CSS px 与 rem 互转", tagText: "单位示例" },
];

const COLOR_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "#38bdf8", desc: "6 位 HEX 色值转 RGB / HSL / RGBA", tagText: "色值示例" },
  { query: "#ff6b6b", desc: "按 ↓ 可展开四格式对照并预览色块", tagText: "色值示例" },
  { query: "rgb(56, 189, 248)", desc: "RGB 色值转 HEX 与 HSL", tagText: "色值示例" },
  { query: "hsl(198, 93%, 60%)", desc: "HSL 色值转 HEX 与 RGB", tagText: "色值示例" },
];

const RADIX_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "0xff", desc: "十六进制转十进制 / 二进制 / 八进制", tagText: "进制示例" },
  { query: "0b1010", desc: "二进制转十进制与十六进制", tagText: "进制示例" },
  { query: "0o755", desc: "八进制转十进制与十六进制", tagText: "进制示例" },
  { query: "255 转16进制", desc: "十进制转十六进制（0xFF）", tagText: "进制示例" },
  { query: "255 转二进制", desc: "十进制转二进制（0b11111111）", tagText: "进制示例" },
];

const TIMESTAMP_GUIDE_EXAMPLES: QuickToolExampleItem[] = [
  { query: "现在时间戳", desc: "获取当前秒级时间戳与本地时间", tagText: "时间示例" },
  { query: "now", desc: "英文快捷指令获取当前时间戳", tagText: "时间示例" },
  { query: "1700000000", desc: "10/13 位时间戳转本地时间与 ISO 8601", tagText: "时间示例" },
];

/**
 * Pure synchronous quick-tool evaluator.
 * Explicitly skips pure math expressions so calculator retains full priority.
 */
export function evaluateQuickTool(
  query: string,
  config?: Record<string, unknown>,
  fxRates?: FxRatesPayload | null
): QuickToolResult | null {
  const trimmed = cleanColloquialQuery(query);
  if (!trimmed) return null;
  if (looksLikeMathExpression(trimmed)) return null;

  const basePx = Number(config?.basePx ?? 16) || 16;
  const copyColorFormat =
    typeof config?.copyColorFormat === "string" ? config.copyColorFormat : "hex";
  const enableLiveFx = config?.enableLiveFx !== false;
  const defaultTargetCurrency =
    typeof config?.defaultTargetCurrency === "string"
      ? config.defaultTargetCurrency
      : "CNY";
  const connectorPattern = buildConnectorPattern(getEffectiveConnectors(config));

  return (
    tryRadix(trimmed, connectorPattern) ??
    tryColor(trimmed, copyColorFormat) ??
    tryTimestamp(trimmed) ??
    tryCurrency(
      trimmed,
      connectorPattern,
      defaultTargetCurrency,
      enableLiveFx,
      fxRates
    ) ??
    tryUnits(trimmed, connectorPattern, basePx)
  );
}

export const quickToolsModule: LauncherModule = {
  manifest: {
    id: "mod-quick-tools",
    name: "快捷换算",
    description: "口语汇率、常用单位、时间戳、色值与进制即时转换",
    group: "builtin",
    icon: "mod-quick-tools",
    accent: "#34d399",
    defaultEnabled: true,
    commands: [],
    settingsSchema: [
      {
        key: "enableLiveFx",
        label: "启用实时汇率",
        description: "优先使用最新获取的实时汇率，离线时自动改用参考汇率",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "defaultTargetCurrency",
        label: "默认目标币种",
        description: "仅输入单一币种（如 $100）时默认换算成的目标币种",
        type: "select",
        defaultValue: "CNY",
        options: [
          { label: "CNY — 人民币", value: "CNY" },
          { label: "USD — 美元", value: "USD" },
          { label: "EUR — 欧元", value: "EUR" },
          { label: "JPY — 日元", value: "JPY" },
          { label: "HKD — 港币", value: "HKD" },
          { label: "GBP — 英镑", value: "GBP" },
          { label: "KRW — 韩元", value: "KRW" },
          { label: "TWD — 新台币", value: "TWD" },
          { label: "SGD — 新加坡元", value: "SGD" },
          { label: "AUD — 澳元", value: "AUD" },
          { label: "CAD — 加元", value: "CAD" },
          { label: "CHF — 瑞士法郎", value: "CHF" },
          { label: "THB — 泰铢", value: "THB" },
          { label: "MYR — 林吉特", value: "MYR" },
        ],
      },
      {
        key: "basePx",
        label: "CSS rem 基准像素",
        description: "用于 px 与 rem 互转（默认 16px）",
        type: "number",
        defaultValue: 16,
        min: 1,
        max: 64,
        step: 1,
        unit: "px",
      },
      {
        key: "copyColorFormat",
        label: "色值默认复制格式",
        type: "select",
        defaultValue: "hex",
        options: [
          { label: "RGB — rgb(r, g, b)", value: "rgb" },
          { label: "HSL — hsl(h, s%, l%)", value: "hsl" },
          { label: "HEX — #rrggbb", value: "hex" },
        ],
      },
    ],
  },

  evaluateHeroSync(query, ctx) {
    const config = ctx.settings.modules["mod-quick-tools"]?.config;
    const res = evaluateQuickTool(query, config, ctx.getFxRates());
    if (!res) return null;

    const drawer =
      res.drawerItems && res.drawerItems.length > 0
        ? {
            title: res.drawerTitle || "更多换算结果",
            items: res.drawerItems.map((entry) => ({
              id: entry.id,
              label: entry.label,
              value: entry.value,
              meta: entry.meta,
              swatchColor: entry.swatchColor,
              onSelect: async () => {
                await ctx.copyAndHide(entry.copyValue, `已复制：${entry.copyValue}`);
              },
            })),
          }
        : undefined;

    return {
      moduleId: "mod-quick-tools",
      kind: "quick-tool",
      status: "ok",
      badgeText: res.badgeText,
      shortBadge: res.shortBadge,
      expression: res.expression,
      primaryText: res.primaryText,
      rawValue: res.rawValue,
      secondaryText: res.secondaryText,
      primaryActionLabel: "复制结果",
      drawer,
      onPrimaryAction: async () => {
        await ctx.copyAndHide(res.rawValue, `已复制：${res.rawValue}`);
      },
    };
  },

  queryItemsSync(query, ctx): ResultRowModel[] {
    const lower = query.trim().toLowerCase();
    let examples: QuickToolExampleItem[] | null = null;
    let baseScore = 1120;

    if (["汇率", "币种"].includes(lower)) {
      examples = FX_GUIDE_EXAMPLES;
    } else if (["hl", "huilv"].includes(lower)) {
      examples = FX_GUIDE_EXAMPLES;
      baseScore = 620;
    } else if (["换算", "快捷换算"].includes(lower)) {
      examples = OVERVIEW_GUIDE_EXAMPLES;
    } else if (
      [
        "单位",
        "单位换算",
        "重量换算",
        "长度换算",
        "温度换算",
        "存储换算",
        "面积换算",
      ].includes(lower)
    ) {
      examples = UNIT_GUIDE_EXAMPLES;
    } else if (["unit", "units"].includes(lower)) {
      examples = UNIT_GUIDE_EXAMPLES;
      baseScore = 620;
    } else if (["色值", "色值转换", "颜色", "颜色转换", "配色"].includes(lower)) {
      examples = COLOR_GUIDE_EXAMPLES;
    } else if (["color", "hex", "rgb", "hsl"].includes(lower)) {
      examples = COLOR_GUIDE_EXAMPLES;
      baseScore = 620;
    } else if (
      [
        "进制",
        "进制转换",
        "二进制",
        "2进制",
        "十六进制",
        "16进制",
        "八进制",
        "8进制",
      ].includes(lower)
    ) {
      examples = RADIX_GUIDE_EXAMPLES;
    } else if (["radix", "bin", "oct"].includes(lower)) {
      examples = RADIX_GUIDE_EXAMPLES;
      baseScore = 620;
    } else if (lower === "timestamp") {
      examples = TIMESTAMP_GUIDE_EXAMPLES;
      baseScore = 620;
    }

    if (!examples) {
      return [];
    }

    return examples.map((ex, idx) => ({
      id: `quick-tools:example:${lower}:${idx}`,
      moduleId: "mod-quick-tools",
      title: ex.query,
      subtitle: ex.desc,
      score: baseScore - idx,
      icon: "mod-quick-tools",
      tagText: ex.tagText,
      primaryActionLabel: "填入示例",
      onPrimaryAction: () => {
        ctx.prefillQuery(ex.query);
      },
      onTabComplete: () => {
        ctx.prefillQuery(ex.query);
      },
    }));
  },
};
