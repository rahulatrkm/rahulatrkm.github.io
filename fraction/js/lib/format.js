// Number, money, time and size formatters. Money, hours and ranges follow the Python CLI
// (fraction_ml.catalog.estimate._fmt_money / _hours / _range) so both show the same figures.

export const DASH = "–";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

// Python's "{:g}": up to 6 significant digits, no trailing zeros.
export function g(x, digits = 6) {
  if (!isNum(x)) return DASH;
  if (x === 0) return "0";
  const s = Number(x.toPrecision(digits));
  const abs = Math.abs(s);
  if (abs >= 1e16 || abs < 1e-5) return s.toExponential().replace("e+", "e");
  return String(s);
}

export function fmtNum(x, maxDigits = 2) {
  if (!isNum(x)) return DASH;
  return x.toLocaleString("en-US", { maximumFractionDigits: maxDigits });
}

export function fmtInt(x) {
  if (!isNum(x)) return DASH;
  return Math.round(x).toLocaleString("en-US");
}

export function fmtMoney(x) {
  if (!isNum(x)) return "n/a";
  if (x < 0.01) return "<$0.01";
  if (x >= 100) return "$" + Math.round(x).toLocaleString("en-US");
  if (x >= 1) return "$" + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return "$" + x.toFixed(3);
}

// Hourly or per-token prices: "$2.59", "$0.526".
export function fmtRate(x) {
  if (!isNum(x)) return DASH;
  if (x >= 100) return "$" + x.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (x >= 1) return "$" + x.toFixed(2);
  return "$" + Number(x.toPrecision(3)).toString();
}

export function fmtHours(h) {
  if (!isNum(h)) return "n/a";
  if (h < 1 / 60) return "<1 min";
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
}

export function fmtRange(lo, hi, fmt = fmtNum) {
  if (!isNum(lo) || !isNum(hi)) return "n/a";
  const a = fmt(lo);
  const b = fmt(hi);
  return a === b || Math.abs(lo - hi) <= 1e-9 * Math.max(Math.abs(lo), Math.abs(hi)) ? a : `${a}–${b}`;
}

export function fmtPair(pair, fmt = fmtNum) {
  return Array.isArray(pair) ? fmtRange(pair[0], pair[1], fmt) : "n/a";
}

// Parameter count in billions: 0.135 -> "135M", 4.66 -> "4.66B"; "~" marks approximate counts.
export function fmtParams(b, approx = false) {
  if (!isNum(b)) return DASH;
  const s = b < 1 ? `${g(Math.round(b * 1000 * 10) / 10)}M` : `${g(b)}B`;
  return approx ? `~${s}` : s;
}

// context_k is the exact length / 1024; a vendor's rounded "1M" is stored as 1000 (derive.context_label).
export function fmtContext(k) {
  if (!isNum(k)) return DASH;
  if (k >= 1000 && k % 1000 === 0) return `${g(k / 1000)}M`;
  return Number.isInteger(k) ? `${k.toLocaleString("en-US")}K` : `${g(k)}K`;
}

export function fmtCompact(x) {
  if (!isNum(x)) return DASH;
  const abs = Math.abs(x);
  const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]];
  for (const [v, u] of units) if (abs >= v) return `${g(Number((x / v).toPrecision(3)))}${u}`;
  return g(Number(x.toPrecision(3)));
}

export function fmtFlops(x) {
  if (!isNum(x) || x <= 0) return DASH;
  const e = Math.floor(Math.log10(x));
  return `${(x / 10 ** e).toFixed(2)}e${e}`;
}

export function fmtGb(x) {
  if (!isNum(x)) return DASH;
  return `${x >= 100 ? Math.round(x) : x.toFixed(1)} GB`;
}

export function fmtPct(x, digits = 1) {
  if (!isNum(x)) return DASH;
  return `${(x * 100).toFixed(digits)}%`;
}

export function fmtBytes(n) {
  if (!isNum(n)) return DASH;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i += 1;
  } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function fmtMs(x) {
  if (!isNum(x)) return DASH;
  if (x >= 1000) return `${(x / 1000).toFixed(x >= 10000 ? 0 : 1)} s`;
  return `${x >= 10 ? Math.round(x) : x.toFixed(1)} ms`;
}

export function fmtScore(x, digits = 3) {
  if (!isNum(x)) return DASH;
  return Number(x.toFixed(digits)).toString();
}

function parseTime(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

// "2026-11-28 10:00 UTC"; dates without a time stay as they are ("2026-11").
export function fmtDateTime(iso) {
  if (!iso) return DASH;
  if (!/T\d/.test(String(iso))) return String(iso);
  const d = parseTime(iso);
  if (!d) return String(iso);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

export function fmtRelative(iso, now = Date.now()) {
  const d = parseTime(iso);
  if (!d) return "";
  const s = Math.round((d.getTime() - now) / 1000);
  const abs = Math.abs(s);
  const [v, u] = abs < 60 ? [abs, "s"] : abs < 3600 ? [Math.round(abs / 60), "min"] : abs < 172800 ? [Math.round(abs / 3600), "h"]
    : [Math.round(abs / 86400), "days"];
  if (abs < 5) return "just now";
  return s < 0 ? `${v} ${u} ago` : `in ${v} ${u}`;
}

export function fmtDuration(startIso, endIso, now = Date.now()) {
  const a = parseTime(startIso);
  if (!a) return DASH;
  const b = parseTime(endIso);
  const ms = (b ? b.getTime() : now) - a.getTime();
  if (ms < 0) return DASH;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

// "examples_needed" -> "Examples needed"
export function humanize(key) {
  const s = String(key ?? "").replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

export function yesNo(v) {
  if (v === true) return "yes";
  if (v === false) return "no";
  return "unknown";
}

export function plural(n, word, many = `${word}s`) {
  return `${fmtInt(n)} ${n === 1 ? word : many}`;
}
