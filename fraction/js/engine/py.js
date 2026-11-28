// Python semantics the engine needs so that every number and string equals what fraction-ml prints:
// truthiness, str()/repr(), the format-spec mini-language (g, e, f, %, ","), round(), sum(),
// statistics.median, tuple ordering, min()/max()/sorted() tie rules, code-point slicing,
// str.strip(), the Unicode classes behind re's \s, \w and \d, float() and utils.parse_date.
// Rounding is exact: decimal digits come from the binary value with BigInt arithmetic and ties
// go to even, as in CPython (JavaScript's toFixed/toPrecision round ties away from zero).

export class EngineError extends Error {
  constructor(message) {
    super(message);
    this.name = "EngineError";
  }
}

// ---------------------------------------------------------------------------- Unicode classes
// Python's \s and str.isspace(), \w (str.isalnum() or "_") and \d (decimal digits), for RegExp(..., "u").
export const S = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
export const W = "[\\p{L}\\p{N}_]";
export const D = "\\p{Nd}";
const STRIP_RE = new RegExp(`^${S}+|${S}+$`, "gu");
const DIGIT_RE = /\p{Nd}/u;
const NON_ASCII_DIGIT_RE = /[^\x00-\x7f]/;
const NON_PRINTABLE_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;
const SURROGATE_RE = /[\uD800-\uDFFF]/;

/** Python str.strip() with no arguments. */
export function strip(s) {
  return s.replace(STRIP_RE, "");
}

/** Python str.rstrip(chars) for ASCII ``chars``. */
export function rstripChars(s, chars) {
  let i = s.length;
  while (i > 0 && chars.includes(s[i - 1])) i--;
  return s.slice(0, i);
}

/** len(s): Python counts code points, JavaScript counts UTF-16 units. */
export function cpLen(s) {
  return SURROGATE_RE.test(s) ? Array.from(s).length : s.length;
}

/** s[a:b] by code points (non-negative indices). */
export function cpSlice(s, a, b) {
  return SURROGATE_RE.test(s) ? Array.from(s).slice(a, b).join("") : s.slice(a, b);
}

/** s[:1].upper() + s[1:] */
export function upperFirst(s) {
  if (!s) return s;
  const first = String.fromCodePoint(s.codePointAt(0));
  return first.toUpperCase() + s.slice(first.length);
}

/** Decimal digits of any script to ASCII (Python's float() and int() accept them). Unicode encodes
 * each script's digits 0-9 as one contiguous run, so a digit's value is its offset in its run. */
export function asciiDigits(s) {
  if (!NON_ASCII_DIGIT_RE.test(s)) return s;
  let out = "";
  for (const ch of s) {
    let c = ch.codePointAt(0);
    if (c > 0x7f && DIGIT_RE.test(ch)) {
      let k = 0;
      while (DIGIT_RE.test(String.fromCodePoint(c - k - 1))) k++;
      out += String(k % 10);
    } else {
      out += ch;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------- objects and truthiness
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** dict.get(key): own properties only, missing -> null. */
export function get(o, k) {
  if (o === null || typeof o !== "object" || !hasOwn(o, k)) return null;
  const v = o[k];
  return v === undefined ? null : v;
}

export function has(o, k) {
  return o !== null && typeof o === "object" && hasOwn(o, k);
}

export function isDict(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Python truthiness of a JSON value (NaN is truthy, empty containers are falsy). */
export function truthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (v === true) return true;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string" || Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return Boolean(v);
}

/** Python ``a or b or c``: the first truthy value, else the last one. */
export function or(...vals) {
  for (let i = 0; i < vals.length - 1; i++) if (truthy(vals[i])) return vals[i];
  return vals[vals.length - 1];
}

function setKey(out, k, v) {
  if (k === "__proto__") Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  else out[k] = v;
}

/** Deep copy of JSON data (results never share objects with the catalogue). */
export function clone(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(clone);
  const out = {};
  for (const k of Object.keys(v)) setKey(out, k, clone(v[k]));
  return out;
}

/** {k: v for k, v in d.items() if not str(k).startswith("_")} (a copy) */
export function publicKeys(d) {
  const out = {};
  for (const k of Object.keys(d)) if (k[0] !== "_") setKey(out, k, clone(d[k]));
  return out;
}

// ---------------------------------------------------------------------------- str() and repr()
function hex(c, n) {
  return c.toString(16).padStart(n, "0");
}

/** repr() of a str. */
export function strRepr(s) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === q || ch === "\\") out += "\\" + ch;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (c < 0x20 || c === 0x7f) out += "\\x" + hex(c, 2);
    else if (c < 0x7f) out += ch;
    else if (NON_PRINTABLE_RE.test(ch)) out += c <= 0xff ? "\\x" + hex(c, 2) : c <= 0xffff ? "\\u" + hex(c, 4) : "\\U" + hex(c, 8);
    else out += ch;
  }
  return out + q;
}

/** repr() of a float: the shortest round-trip digits, exponent form outside 1e-4 <= |x| < 1e16. */
export function floatRepr(x) {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  const sign = x < 0 || Object.is(x, -0) ? "-" : "";
  const ax = Math.abs(x);
  if (ax === 0) return sign + "0.0";
  const [mant, exp] = ax.toExponential().split("e");
  const digits = mant.replace(".", "");
  const k = Number(exp);
  if (k >= -4 && k < 16) {
    if (k < 0) return sign + "0." + "0".repeat(-k - 1) + digits;
    const intPart = digits.slice(0, k + 1).padEnd(k + 1, "0");
    return sign + intPart + "." + (digits.slice(k + 1) || "0");
  }
  const mantissa = digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "");
  return sign + mantissa + "e" + (k < 0 ? "-" : "+") + String(Math.abs(k)).padStart(2, "0");
}

/** str() of a JSON value. JSON numbers do not say int or float: integral values print as ints. */
export function pyStr(v) {
  if (v === null || v === undefined) return "None";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) ? BigInt(v).toString() : floatRepr(v);
  if (Array.isArray(v)) return "[" + v.map(repr).join(", ") + "]";
  if (typeof v === "object") return "{" + Object.entries(v).map(([k, x]) => strRepr(k) + ": " + repr(x)).join(", ") + "}";
  return String(v);
}

/** repr() of a JSON value. */
export function repr(v) {
  return typeof v === "string" ? strRepr(v) : pyStr(v);
}

// ---------------------------------------------------------------------------- exact decimal rounding
const DV = new DataView(new ArrayBuffer(8));
const POW10 = [1n];

function pow10(n) {
  while (POW10.length <= n) POW10.push(POW10[POW10.length - 1] * 10n);
  return POW10[n];
}

/** |x| = m * 2**e exactly (x finite, non-zero). */
function decompose(x) {
  DV.setFloat64(0, Math.abs(x));
  const hi = DV.getUint32(0);
  const lo = DV.getUint32(4);
  const be = (hi >>> 20) & 0x7ff;
  const m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  return be === 0 ? [m, -1074] : [m | (1n << 52n), be - 1075];
}

/** round(num / den), ties to even (num >= 0, den > 0). */
function divRoundEven(num, den) {
  const q = num / den;
  const twice = 2n * (num - q * den);
  return twice > den || (twice === den && (q & 1n) === 1n) ? q + 1n : q;
}

/** Fixed-point digits of |x| with ``nd`` decimals ("12.35"). */
function fixedDigits(ax, nd) {
  if (ax === 0) return nd > 0 ? "0." + "0".repeat(nd) : "0";
  const [m, e] = decompose(ax);
  const num = m * pow10(nd);
  const n = e >= 0 ? num << BigInt(e) : divRoundEven(num, 1n << BigInt(-e));
  if (nd === 0) return n.toString();
  const s = n.toString().padStart(nd + 1, "0");
  return s.slice(0, s.length - nd) + "." + s.slice(s.length - nd);
}

/** ``p`` significant digits of |x| > 0 and the decimal exponent of the first one. */
function sigDigits(ax, p) {
  const [m, e] = decompose(ax);
  const num = e >= 0 ? m << BigInt(e) : m;
  const den = e >= 0 ? 1n : 1n << BigInt(-e);
  const atLeast = (k) => (k >= 0 ? num >= den * pow10(k) : num * pow10(-k) >= den);
  let k = Math.floor(Math.log10(ax));
  while (!atLeast(k)) k--;
  while (atLeast(k + 1)) k++;
  const sh = p - 1 - k;
  let d = sh >= 0 ? divRoundEven(num * pow10(sh), den) : divRoundEven(num, den * pow10(-sh));
  if (d === pow10(p)) {
    d = pow10(p - 1);
    k += 1;
  }
  return [d.toString(), k];
}

function stripZeros(s) {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function expSuffix(k, upper) {
  return (upper ? "E" : "e") + (k < 0 ? "-" : "+") + String(Math.abs(k)).padStart(2, "0");
}

function formatG(ax, p, upper) {
  if (p === 0) p = 1;
  if (ax === 0) return "0";
  const [d, k] = sigDigits(ax, p);
  if (k >= -4 && k < p) {
    const s = k >= 0 ? d.slice(0, k + 1) + (k + 1 < d.length ? "." + d.slice(k + 1) : "") : "0." + "0".repeat(-k - 1) + d;
    return stripZeros(s);
  }
  return stripZeros(d[0] + (d.length > 1 ? "." + d.slice(1) : "")) + expSuffix(k, upper);
}

function formatE(ax, p, upper) {
  if (ax === 0) return (p > 0 ? "0." + "0".repeat(p) : "0") + expSuffix(0, upper);
  const [d, k] = sigDigits(ax, p + 1);
  return d[0] + (p > 0 ? "." + d.slice(1) : "") + expSuffix(k, upper);
}

function group3(intDigits) {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function withGrouping(s) {
  const m = /^(\d+)(.*)$/s.exec(s);
  return m ? group3(m[1]) + m[2] : s;
}

const SPEC_RE = /^(,)?(?:\.(\d+))?([eEfFgG%d]?)$/;

/**
 * format(x, spec) for the specs fraction-ml uses: "g", ".3g", ".0f", ".2f", ",.1f", ".0%", "," ...
 * (grouping, precision and type; no fill, align, sign or width). Integral numbers with no type or
 * "d" format as Python ints; every other case formats as a float.
 */
const SPECS = new Map();

export function format(x, spec) {
  let m = SPECS.get(spec);
  if (m === undefined) {
    m = SPEC_RE.exec(spec);
    if (!m) throw new Error(`format spec ${JSON.stringify(spec)} is not supported`);
    SPECS.set(spec, m);
  }
  const grouping = m[1] === ",";
  const prec = m[2] === undefined ? null : Number(m[2]);
  let type = m[3];
  if (x === null || x === undefined) throw new EngineError("unsupported format string passed to NoneType.__format__");
  if (typeof x === "boolean") {
    if (spec === "") return x ? "True" : "False";
    x = x ? 1 : 0;
  }
  if (typeof x !== "number") throw new EngineError(`unsupported format string passed to ${typeof x}.__format__`);
  if ((type === "" || type === "d") && prec === null && Number.isInteger(x)) {
    const s = BigInt(x).toString();
    const neg = s.startsWith("-");
    const body = neg ? s.slice(1) : s;
    return (neg ? "-" : "") + (grouping ? group3(body) : body);
  }
  if (type === "d") throw new EngineError("Unknown format code 'd' for object of type 'float'");
  const upper = type === "F" || type === "G" || type === "E";
  let pct = "";
  if (type === "%") {
    x *= 100;
    type = "f";
    pct = "%";
  }
  const sign = x < 0 || Object.is(x, -0) ? "-" : "";
  if (Number.isNaN(x)) return (upper ? "NAN" : "nan") + pct;
  if (!Number.isFinite(x)) return sign + (upper ? "INF" : "inf") + pct;
  const ax = Math.abs(x);
  let body;
  if (type === "f" || type === "F") body = fixedDigits(ax, prec === null ? 6 : prec);
  else if (type === "e" || type === "E") body = formatE(ax, prec === null ? 6 : prec, upper);
  else if (type === "g" || type === "G") body = formatG(ax, prec === null ? 6 : prec, upper);
  else if (prec === null) body = floatRepr(ax);
  else {
    // no type with a precision: like "g", but fixed notation keeps one decimal ("1.0")
    body = formatG(ax, prec, false);
    if (/^\d+$/.test(body)) body += ".0";
  }
  if (grouping && !/[eE]/.test(body)) body = withGrouping(body);
  return sign + body + pct;
}

/** round(x, nd): the correctly rounded decimal (ties to even) read back as a float. */
export function round(x, nd) {
  if (!Number.isFinite(x) || x === 0) return x;
  const v = Number(fixedDigits(Math.abs(x), nd));
  return x < 0 ? -v : v;
}

// ---------------------------------------------------------------------------- float()
const DIGITPART = `${D}(?:_?${D})*`;
const FLOAT_RE = new RegExp(`^[+-]?(?:(?:${DIGITPART})?\\.${DIGITPART}|${DIGITPART}\\.?)(?:[eE][+-]?${DIGITPART})?$`, "u");
const SPECIAL_FLOAT_RE = /^([+-]?)(inf|infinity|nan)$/i;

/** Python float(x) for numbers, booleans and numeric strings (ValueError -> EngineError). */
export function toPyFloat(v) {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const s = strip(v);
    const special = SPECIAL_FLOAT_RE.exec(s);
    if (special) return special[2].toLowerCase() === "nan" ? NaN : special[1] === "-" ? -Infinity : Infinity;
    if (FLOAT_RE.test(s)) return Number(asciiDigits(s).replaceAll("_", ""));
    throw new EngineError(`could not convert string to float: ${strRepr(v)}`);
  }
  const type = v === null || v === undefined ? "NoneType" : typeof v;
  throw new EngineError(`float() argument must be a string or a real number, not '${type}'`);
}

// ---------------------------------------------------------------------------- ordering
const SURROGATE_ANY = /[\uD800-\uDFFF]/;

/** Python str ordering (by code point; JavaScript's < compares UTF-16 units). */
export function strCmp(a, b) {
  if (!SURROGATE_ANY.test(a) && !SURROGATE_ANY.test(b)) return a < b ? -1 : a > b ? 1 : 0;
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d < 0 ? -1 : 1;
  }
  return x.length - y.length < 0 ? -1 : x.length > y.length ? 1 : 0;
}

/** Python ordering of numbers, booleans, strings and tuples (arrays). */
export function cmp(a, b) {
  if (Array.isArray(a)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = cmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
  }
  if (typeof a === "string") return strCmp(a, b);
  const x = Number(a);
  const y = Number(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** sorted(xs, key=key): stable. */
export function sortBy(xs, key) {
  return xs
    .map((v, i) => [key(v), i, v])
    .sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1])
    .map((t) => t[2]);
}

/** min(xs, key=key): the first minimal item. */
export function minBy(xs, key) {
  let best;
  let bestKey;
  xs.forEach((v, i) => {
    const k = key(v);
    if (i === 0 || cmp(k, bestKey) < 0) [best, bestKey] = [v, k];
  });
  return best;
}

/** max(xs, key=key): the first maximal item. */
export function maxBy(xs, key) {
  let best;
  let bestKey;
  xs.forEach((v, i) => {
    const k = key(v);
    if (i === 0 || cmp(k, bestKey) > 0) [best, bestKey] = [v, k];
  });
  return best;
}

/** statistics.median */
export function median(xs) {
  const d = [...xs].sort((a, b) => a - b);
  const n = d.length;
  if (n === 0) throw new EngineError("no median for empty data");
  return n % 2 === 1 ? d[(n - 1) / 2] : (d[n / 2 - 1] + d[n / 2]) / 2;
}

// sum() of floats: CPython 3.12+ adds a Neumaier compensation term; 3.11 and older add naively.
// The engine follows 3.12+; the parity tests switch to "naive" when they run on an older Python.
let sumMode = "neumaier";

export function pythonSumMode() {
  return sumMode;
}

export function setPythonSumMode(mode) {
  if (mode !== "neumaier" && mode !== "naive") throw new Error(`sum mode must be "neumaier" or "naive", got ${mode}`);
  sumMode = mode;
}

/** sum(xs) of floats, start 0. */
export function sum(xs) {
  if (xs.length === 0) return 0;
  let f = 0 + xs[0];
  if (sumMode === "naive") {
    for (let i = 1; i < xs.length; i++) f += xs[i];
    return f;
  }
  let c = 0;
  for (let i = 1; i < xs.length; i++) {
    const x = xs[i];
    const t = f + x;
    c += Math.abs(f) >= Math.abs(x) ? f - t + x : x - t + f;
    f = t;
  }
  return c && Number.isFinite(c) ? f + c : f;
}

// ---------------------------------------------------------------------------- dates
const YMD_RE = new RegExp(`^(${D}{4})-(1[0-2]|0[1-9]|[1-9])-(3[01]|[12]${D}|0[1-9]|[1-9]| [1-9])$`, "u");
const YM_RE = new RegExp(`^(${D}{4})-(1[0-2]|0[1-9]|[1-9])$`, "u");
const Y_RE = new RegExp(`^(${D}{4})$`, "u");

function dateOrdinal(y, m, d) {
  if (y < 1) return null;
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return Math.round(t.getTime() / 86400000) + 719163;
}

const ORDINALS = new Map();

/** utils.parse_date(value).toordinal() (YYYY-MM-DD, YYYY-MM or YYYY prefix), or null. */
export function parseDateOrdinal(value) {
  if (value === null || value === undefined || value === "") return null;
  const s = strip(pyStr(value));
  if (!ORDINALS.has(s)) ORDINALS.set(s, dateFromText(s));
  return ORDINALS.get(s);
}

function dateFromText(s) {
  const tries = [
    [YMD_RE, 10],
    [YM_RE, 7],
    [Y_RE, 4],
  ];
  for (const [re, n] of tries) {
    const m = re.exec(cpSlice(s, 0, n));
    if (!m) continue;
    const num = (i) => (m[i] === undefined ? 1 : Number(asciiDigits(m[i]).trim()));
    const ord = dateOrdinal(num(1), num(2), num(3));
    if (ord !== null) return ord;
  }
  return null;
}
