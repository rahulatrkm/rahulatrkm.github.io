// Browser-side dataset profiler (pure; also used by the mock API in Node).
//
// Reads CSV and TSV (RFC 4180 quotes, embedded newlines, CRLF, BOM), JSONL and JSON (an array of
// records, or an object of columns) in chunks, detects the text and label columns the way
// `fraction-ml init` and the platform API do, and returns the platform API's dataset-profile shape
// (docs/PLATFORM_API.md) plus a few local-only fields (column_stats, blocking, sample, ...).
// Nothing here sends data anywhere.

export const ROW_CAP = 200000;
export const CHUNK_BYTES = 1 << 20;
const EARLY_ROWS = 2000;
const MAX_DISTINCT = 1001;
const MAX_COLUMNS = 1000;
const MAX_JSON_OBJECT_BYTES = 64 * 1024 * 1024;
export const MIN_LABELLED_ROWS = 20;
export const MAX_LABELS = 1000;

export const TEXT_NAMES = ["text", "message", "content", "body", "input", "sentence", "review"];
export const LABEL_NAMES = ["label", "labels", "class", "category", "target", "y"];
export const LABEL_NAME_RE = /^(label|labels|target|class|category|y|outcome|tag|verdict|violation|is_.+|has_.+|.*_label)$/i;
export const ID_NAME_RE = /^(id|uuid|guid|.*_id|key|index)$/i;
export const WEIGHT_NAMES = ["weight", "weights", "sample_weight", "example_weight", "w"];

// pandas.read_csv defaults: these cells are missing values; these are booleans.
const NA_VALUES = new Set(["", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN", "<NA>", "N/A",
  "NA", "NULL", "NaN", "None", "n/a", "nan", "null"]);
const TRUE_VALUES = new Set(["True", "TRUE", "true"]);
const FALSE_VALUES = new Set(["False", "FALSE", "false"]);
const NUM_RE = /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;

// fraction_ml.pii.BUILTIN_PATTERNS, applied in fraction-ml's scrub order so counts match what scrubbing removes.
export const PII_ORDER = ["email", "url", "credit_card", "ip", "phone"];
export const PII_KINDS = ["email", "phone", "credit_card", "url", "ip"];
const PII_PATTERNS = {
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  url: /\bhttps?:\/\/[^\s]+/g,
  credit_card: /\b(?:\d[ -]?){12,18}\d\b/g,
  ip: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  phone: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?!\w)/g,
};

export class ProfileError extends Error {}

// ----------------------------------------------------------------------------- small helpers
// Python len(): code points, not UTF-16 units.
export function charLength(s) {
  let n = s.length;
  if (/[\uD800-\uDFFF]/.test(s)) n -= (s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) || []).length;
  return n;
}

function hash53(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// fraction_ml.data._normalize_for_dedupe
export function normalizeText(s) {
  return String(s).toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function pyFloat(n) {
  if (Number.isInteger(n)) return `${n}.0`;
  const s = String(n);
  return s.includes("e") ? n.toExponential().replace(/e([+-])(\d)$/, "e$10$2") : s;
}

// fraction_ml.data._canon for a JSON value: true -> "True", 1.0 -> "1", " x " -> "x".
function canonJson(v) {
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : pyFloat(v);
  if (typeof v === "string") return v.trim();
  return JSON.stringify(v).trim();
}

function strJson(v) {
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : pyFloat(v);
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const round1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const q = (s) => `'${s}'`;

export function detectFormat(filename, sample = "") {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(filename || ""));
  const ext = m ? m[1].toLowerCase() : "";
  if (ext === "csv") return "csv";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "jsonl" || ext === "ndjson") return "jsonl";
  if (ext === "json") return "json";
  const s = String(sample).replace(/^\uFEFF/, "").trimStart();
  if (s.startsWith("[")) return "json";
  if (s.startsWith("{")) {
    const first = s.split(/\r?\n/, 1)[0].trim();
    try {
      JSON.parse(first);
      return "jsonl";
    } catch {
      return "json";
    }
  }
  const line = s.split(/\r?\n/, 1)[0];
  return line.includes("\t") && !line.includes(",") ? "tsv" : "csv";
}

export function contentTypeFor(format) {
  return { csv: "text/csv", tsv: "text/tab-separated-values", jsonl: "application/x-ndjson", json: "application/json" }[format]
    || "application/octet-stream";
}

// ----------------------------------------------------------------------------- SHA-256 (incremental)
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export class Sha256 {
  constructor() {
    this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    this.w = new Uint32Array(64);
    this.buf = new Uint8Array(64);
    this.bufLen = 0;
    this.bytes = 0;
  }

  block(data, off) {
    const w = this.w;
    const h = this.h;
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = ((data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15];
      const b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (k + s1 + ((e & f) ^ (~e & g)) + K256[i] + w[i]) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + k) >>> 0;
  }

  update(data) {
    let i = 0;
    this.bytes += data.length;
    if (this.bufLen) {
      const take = Math.min(64 - this.bufLen, data.length);
      this.buf.set(data.subarray(0, take), this.bufLen);
      this.bufLen += take;
      i = take;
      if (this.bufLen < 64) return this;
      this.block(this.buf, 0);
      this.bufLen = 0;
    }
    for (; i + 64 <= data.length; i += 64) this.block(data, i);
    if (i < data.length) {
      this.buf.set(data.subarray(i), 0);
      this.bufLen = data.length - i;
    }
    return this;
  }

  hex() {
    const bits = this.bytes * 8;
    const pad = new Uint8Array(((this.bufLen < 56 ? 56 : 120) - this.bufLen) + 8);
    pad[0] = 0x80;
    const hi = Math.floor(bits / 4294967296);
    const lo = bits >>> 0;
    const n = pad.length;
    pad[n - 8] = hi >>> 24;
    pad[n - 7] = (hi >>> 16) & 255;
    pad[n - 6] = (hi >>> 8) & 255;
    pad[n - 5] = hi & 255;
    pad[n - 4] = lo >>> 24;
    pad[n - 3] = (lo >>> 16) & 255;
    pad[n - 2] = (lo >>> 8) & 255;
    pad[n - 1] = lo & 255;
    const bytes = this.bytes;
    this.update(pad);
    this.bytes = bytes;
    return Array.from(this.h, (x) => x.toString(16).padStart(8, "0")).join("");
  }
}

// ----------------------------------------------------------------------------- streaming parsers
// RFC 4180: fields in double quotes may hold delimiters, quotes ("") and newlines; CRLF or LF rows.
// A quote inside an unquoted field is literal (pandas does the same). Blank lines are skipped.
export class CsvParser {
  constructor(delimiter, onRow) {
    this.d = delimiter;
    this.onRow = onRow;
    this.field = "";
    this.started = false;
    this.row = [];
    this.inQuotes = false;
    this.afterQuote = false;
    this.pendingCR = false;
    this.line = 1;
    this.rowLine = 1;
    this.quoteLine = 0;
    this.stopped = false;
    this.special = new RegExp(`[${delimiter === "\t" ? "\\t" : delimiter.replace(/[\\\]^-]/g, "\\$&")}\\r\\n"]`, "g");
  }

  push(text) {
    let i = 0;
    const n = text.length;
    if (this.pendingCR) {
      this.pendingCR = false;
      if (n && text[0] === "\n") i = 1;
    }
    while (i < n && !this.stopped) {
      if (this.inQuotes) {
        const j = text.indexOf('"', i);
        const part = j < 0 ? text.slice(i) : text.slice(i, j);
        this.field += part;
        for (let k = part.indexOf("\n"); k >= 0; k = part.indexOf("\n", k + 1)) this.line += 1;
        if (j < 0) return;
        i = j + 1;
        this.inQuotes = false;
        this.afterQuote = true;
        continue;
      }
      if (this.afterQuote) {
        this.afterQuote = false;
        if (text[i] === '"') {
          this.field += '"';
          this.inQuotes = true;
          i += 1;
          continue;
        }
      }
      this.special.lastIndex = i;
      const m = this.special.exec(text);
      const j = m ? m.index : n;
      if (j > i) {
        this.field += text.slice(i, j);
        this.started = true;
      }
      if (!m) return;
      const c = text[j];
      i = j + 1;
      if (c === '"') {
        if (!this.started) {
          this.inQuotes = true;
          this.started = true;
          this.quoteLine = this.line;
        } else this.field += '"';
      } else if (c === this.d) {
        this.endField();
      } else {
        this.endField();
        this.endRow();
        this.line += 1;
        this.rowLine = this.line;
        if (c === "\r") {
          if (i < n) {
            if (text[i] === "\n") i += 1;
          } else this.pendingCR = true;
        }
      }
    }
  }

  endField() {
    this.row.push(this.field);
    this.field = "";
    this.started = false;
  }

  endRow() {
    const row = this.row;
    this.row = [];
    if (row.length === 1 && row[0] === "") return;
    if (this.onRow(row, this.rowLine) === false) this.stopped = true;
  }

  end() {
    if (this.stopped) return;
    if (this.inQuotes) throw new ProfileError(`a quoted field that starts on line ${this.quoteLine} is never closed (missing ")`);
    if (this.started || this.field !== "" || this.row.length) {
      this.endField();
      this.endRow();
    }
  }
}

export function parseDelimited(text, delimiter = ",") {
  const rows = [];
  const p = new CsvParser(delimiter, (r) => {
    rows.push(r);
  });
  p.push(String(text).replace(/^\uFEFF/, ""));
  p.end();
  return rows;
}

export class JsonlParser {
  constructor(onRecord) {
    this.onRecord = onRecord;
    this.rest = "";
    this.line = 0;
    this.stopped = false;
  }

  push(text) {
    const s = this.rest + text;
    let start = 0;
    for (let k = s.indexOf("\n", start); k >= 0 && !this.stopped; k = s.indexOf("\n", start)) {
      this.handle(s.slice(start, k));
      start = k + 1;
    }
    this.rest = this.stopped ? "" : s.slice(start);
  }

  handle(lineText) {
    this.line += 1;
    const t = lineText.trim();
    if (!t) return;
    let obj;
    try {
      obj = JSON.parse(t);
    } catch (e) {
      throw new ProfileError(`line ${this.line} is not valid JSON (${e.message})`);
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new ProfileError(`line ${this.line} is not a JSON object (one record per line)`);
    if (this.onRecord(obj, this.line) === false) this.stopped = true;
  }

  end() {
    if (!this.stopped && this.rest.trim()) this.handle(this.rest);
    this.rest = "";
  }
}

// The records of a top-level JSON array, one at a time (so large files need not be held twice).
// A top-level object of columns ({"text": [...], "label": [...]}) is read whole at the end.
export class JsonParser {
  constructor(onRecord) {
    this.onRecord = onRecord;
    this.state = 0; // 0 before, 1 in array, 2 after array, 3 object form
    this.depth = 0;
    this.inString = false;
    this.escape = false;
    this.collecting = false;
    this.carry = "";
    this.index = 0;
    this.objectText = "";
    this.stopped = false;
  }

  push(text) {
    if (this.state === 3) {
      this.objectText += text;
      if (this.objectText.length > MAX_JSON_OBJECT_BYTES) {
        throw new ProfileError("a JSON object of columns larger than 64 MB cannot be profiled here: use JSONL or a JSON array of records");
      }
      return;
    }
    const n = text.length;
    let start = this.collecting ? 0 : -1;
    for (let i = 0; i < n && !this.stopped; i++) {
      const c = text.charCodeAt(i);
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === 92) this.escape = true;
        else if (c === 34) this.inString = false;
        continue;
      }
      const ws = c === 32 || c === 10 || c === 13 || c === 9;
      if (this.state === 0) {
        if (ws || c === 0xfeff) continue;
        if (c === 91) {
          this.state = 1;
          continue;
        }
        if (c === 123) {
          this.state = 3;
          this.objectText = text.slice(i);
          return;
        }
        throw new ProfileError("a .json file must hold an array of records ([{...}, ...]) or an object of columns");
      }
      if (this.state === 2) {
        if (ws) continue;
        throw new ProfileError("unexpected content after the end of the JSON array");
      }
      if (this.depth === 0 && (c === 44 || c === 93)) {
        if (this.collecting) {
          this.finish(this.carry + text.slice(start, i));
          start = -1;
        } else if (c === 44) throw new ProfileError(`empty item in the JSON array after item ${this.index}`);
        if (c === 93) this.state = 2;
        continue;
      }
      if (ws && !this.collecting) continue;
      if (!this.collecting) {
        this.collecting = true;
        this.carry = "";
        start = i;
      }
      if (c === 34) this.inString = true;
      else if (c === 123 || c === 91) this.depth += 1;
      else if (c === 125 || c === 93) this.depth -= 1;
    }
    if (this.collecting && !this.stopped) this.carry += text.slice(Math.max(start, 0));
  }

  finish(itemText) {
    this.collecting = false;
    this.carry = "";
    this.index += 1;
    let obj;
    try {
      obj = JSON.parse(itemText);
    } catch (e) {
      throw new ProfileError(`item ${this.index} of the JSON array is not valid JSON (${e.message})`);
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new ProfileError(`item ${this.index} of the JSON array is not an object (a record)`);
    if (this.onRecord(obj, this.index) === false) this.stopped = true;
  }

  end() {
    if (this.stopped) return;
    if (this.state === 3) {
      let obj;
      try {
        obj = JSON.parse(this.objectText);
      } catch (e) {
        throw new ProfileError(`the file is not valid JSON (${e.message})`);
      }
      const cols = Object.keys(obj);
      const index = [];
      const seen = new Set();
      for (const c of cols) {
        const v = obj[c];
        const keys = Array.isArray(v) ? v.map((_, i) => String(i)) : v && typeof v === "object" ? Object.keys(v) : null;
        if (!keys) throw new ProfileError(`column ${q(c)} must be a list or an object of values`);
        for (const k of keys) {
          if (seen.has(k)) continue;
          seen.add(k);
          index.push(k);
        }
      }
      for (const k of index) {
        const rec = {};
        for (const c of cols) {
          const v = obj[c];
          rec[c] = Array.isArray(v) ? v[Number(k)] : v[k];
        }
        if (this.onRecord(rec, Number(k)) === false) return;
      }
      return;
    }
    if (this.state === 0) throw new ProfileError("the file is empty");
    if (this.state === 1) throw new ProfileError("the JSON array is never closed (missing ])");
  }
}

// ----------------------------------------------------------------------------- column statistics
class ColumnStats {
  constructor(name) {
    this.name = name;
    this.nonNull = 0;
    this.allNumeric = true;
    this.allInteger = true;
    this.allBool = true;
    this.lenSum = 0;
    this.distinct = new Map();
    this.overflow = false;
  }

  addCsv(v) {
    if (v === undefined || NA_VALUES.has(v)) return;
    this.nonNull += 1;
    if (this.allBool && !TRUE_VALUES.has(v) && !FALSE_VALUES.has(v)) this.allBool = false;
    if (this.allNumeric) {
      if (!NUM_RE.test(v)) this.allNumeric = false;
      else if (this.allInteger && !Number.isInteger(Number(v))) this.allInteger = false;
    }
    this.lenSum += charLength(v);
    this.count(v.trim());
  }

  addJson(v) {
    if (v === undefined || v === null) return;
    this.nonNull += 1;
    if (typeof v !== "boolean") this.allBool = false;
    if (typeof v !== "number") this.allNumeric = false;
    else if (!Number.isInteger(v)) this.allInteger = false;
    this.lenSum += charLength(strJson(v));
    this.count(canonJson(v));
  }

  count(key) {
    if (this.overflow) return;
    const c = this.distinct.get(key);
    if (c) this.distinct.set(key, c + 1);
    else if (this.distinct.size < MAX_DISTINCT) this.distinct.set(key, 1);
    else this.overflow = true;
  }

  get kind() {
    if (this.nonNull === 0) return "empty";
    if (this.allBool) return "bool";
    if (this.allNumeric) return "numeric";
    return "string";
  }

  get avgLen() {
    return this.nonNull ? this.lenSum / this.nonNull : 0;
  }

  // fraction-ml canonical label for a stored key (CSV keys are raw text until the column type is known).
  canon(key, source) {
    if (source !== "csv") return key;
    if (this.allBool) return TRUE_VALUES.has(key) ? "True" : FALSE_VALUES.has(key) ? "False" : key;
    if (this.allNumeric) {
      const n = Number(key);
      return Number.isInteger(n) ? String(n) : pyFloat(n);
    }
    return key;
  }

  canonicalCounts(source) {
    const out = new Map();
    for (const [k, c] of this.distinct) {
      const key = this.canon(k, source);
      out.set(key, (out.get(key) || 0) + c);
    }
    return out;
  }
}

// ----------------------------------------------------------------------------- the profiler
export class Profiler {
  constructor({ filename = "data", format = "csv", bytes = null, textCol = null, labelCol = null, rowCap = ROW_CAP,
    detection = null, sampleSize = 5 } = {}) {
    this.sampleSize = sampleSize;
    this.filename = filename;
    this.format = format;
    this.source = format === "csv" || format === "tsv" ? "csv" : "json";
    this.bytes = bytes;
    this.explicit = { text: textCol || null, label: labelCol || null };
    this.presetDetection = detection;
    this.rowCap = rowCap;
    this.columns = [];
    this.index = new Map();
    this.stats = [];
    this.rows = 0;
    this.truncated = false;
    this.stopped = false;
    this.failed = false;
    this.blocking = [];
    this.notes = [];
    this.buffer = [];
    this.decided = null;
    this.headerSeen = false;
    this.extraFields = 0;
    this.extraFieldsLine = 0;
    this.tooManyColumns = false;
    this.t = { textRows: 0, charSum: 0, tokens: [], empty: 0, unlabelled: 0, usable: 0, duplicates: 0, seen: new Map(),
      pii: Object.fromEntries(PII_KINDS.map((k) => [k, 0])), sample: [] };
    if (this.source === "csv") this.parser = new CsvParser(format === "tsv" ? "\t" : ",", (row, line) => this.onCsvRow(row, line));
    else if (format === "jsonl") this.parser = new JsonlParser((rec) => this.onRecord(rec));
    else this.parser = new JsonParser((rec) => this.onRecord(rec));
  }

  push(text) {
    if (this.stopped) return;
    try {
      this.parser.push(text);
    } catch (e) {
      this.fail(e);
    }
  }

  end() {
    if (this.stopped) return;
    try {
      this.parser.end();
    } catch (e) {
      this.fail(e);
    }
  }

  fail(e) {
    if (!(e instanceof ProfileError)) throw e;
    this.blocking.push(e.message);
    this.failed = true;
    this.stopped = true;
  }

  addColumn(name) {
    if (this.columns.length >= MAX_COLUMNS) {
      this.tooManyColumns = true;
      return -1;
    }
    this.index.set(name, this.columns.length);
    this.columns.push(name);
    this.stats.push(new ColumnStats(name));
    return this.columns.length - 1;
  }

  onCsvRow(fields, line) {
    if (!this.headerSeen) {
      this.headerSeen = true;
      const used = new Map();
      fields.forEach((f, i) => {
        let name = f.trim() === "" ? `Unnamed: ${i}` : f;
        if (used.has(name)) {
          let k = used.get(name);
          while (used.has(`${name}.${k}`)) k += 1;
          used.set(name, k + 1);
          name = `${name}.${k}`;
        }
        used.set(name, used.get(name) || 1);
        this.addColumn(name);
      });
      return true;
    }
    if (fields.length > this.columns.length) {
      this.extraFields += 1;
      if (!this.extraFieldsLine) this.extraFieldsLine = line;
    }
    return this.addRow(fields);
  }

  onRecord(rec) {
    const values = new Array(this.columns.length);
    for (const k of Object.keys(rec)) {
      let i = this.index.get(k);
      if (i === undefined) {
        i = this.addColumn(k);
        if (i < 0) continue;
      }
      values[i] = rec[k];
    }
    return this.addRow(values);
  }

  addRow(values) {
    if (this.rows >= this.rowCap) {
      this.truncated = true;
      this.stopped = true;
      return false;
    }
    this.rows += 1;
    const csv = this.source === "csv";
    for (let i = 0; i < this.stats.length; i++) {
      if (csv) this.stats[i].addCsv(values[i]);
      else this.stats[i].addJson(values[i]);
    }
    if (this.decided) this.addTextRow(values);
    else {
      this.buffer.push(values);
      if (this.buffer.length >= EARLY_ROWS) this.decide();
    }
    return true;
  }

  decide() {
    const det = detectColumns(this);
    this.decided = det;
    if (!det.error) for (const v of this.buffer) this.addTextRow(v);
    this.buffer = [];
  }

  cell(values, col) {
    const i = this.index.get(col);
    const v = i === undefined ? undefined : values[i];
    if (this.source === "csv") return v === undefined || NA_VALUES.has(v) ? null : v;
    return v === undefined || v === null ? null : strJson(v);
  }

  labelKey(values, col) {
    const i = this.index.get(col);
    const v = i === undefined ? undefined : values[i];
    if (this.source === "csv") return v === undefined || NA_VALUES.has(v) ? null : v.trim();
    return v === undefined || v === null ? null : canonJson(v);
  }

  addTextRow(values) {
    const t = this.t;
    const text = this.cell(values, this.decided.text);
    const label = this.labelKey(values, this.decided.label);
    if (label === null) t.unlabelled += 1;
    if (text === null || !text.trim()) {
      t.empty += 1;
      return;
    }
    t.textRows += 1;
    const chars = charLength(text);
    t.charSum += chars;
    t.tokens.push(chars / 4);
    let s = text.trim();
    for (const kind of PII_ORDER) {
      let hit = false;
      s = s.replace(PII_PATTERNS[kind], () => {
        hit = true;
        return `[${kind.toUpperCase()}]`;
      });
      if (hit) t.pii[kind] += 1;
    }
    if (label === null) return;
    t.usable += 1;
    if (t.sample.length < this.sampleSize) t.sample.push({ text: text.length > 500 ? `${text.slice(0, 500)}...` : text, label });
    const h = hash53(normalizeText(text));
    const prev = t.seen.get(h);
    if (prev === undefined) t.seen.set(h, label);
    else {
      t.duplicates += 1;
      if (typeof prev === "string") {
        if (prev !== label) t.seen.set(h, new Set([prev, label]));
      } else prev.add(label);
    }
  }

  finish() {
    if (!this.decided) this.decide();
    // Re-detect on every row: when the early guess (first rows) differs, the caller runs a second pass.
    if (!this.failed && !this.decided.error && !this.presetDetection) {
      const final = detectColumns(this);
      if (!final.error && (final.text !== this.decided.text || final.label !== this.decided.label)) return { secondPass: final };
      if (!final.error) this.decided = { ...this.decided, reasons: final.reasons, weight: final.weight };
    }
    return { profile: this.result() };
  }

  result() {
    const det = this.decided && !this.decided.error ? this.decided : null;
    const t = this.t;
    const blocking = [...this.blocking];
    if (this.decided && this.decided.error) blocking.push(this.decided.error);
    if (this.tooManyColumns) blocking.push(`more than ${MAX_COLUMNS} columns: is this a table of records?`);
    if (this.extraFields) {
      blocking.push(`${this.extraFields} row(s) have more fields than the header (first on line ${this.extraFieldsLine}); fraction-ml reads the file `
        + "with pandas, which stops there: check the quoting of that line");
    }
    const labelStats = det ? this.stats[this.index.get(det.label)] : null;
    const counts = labelStats ? labelStats.canonicalCounts(this.source) : new Map();
    const labelledRows = [...counts.values()].reduce((a, b) => a + b, 0);
    let labels = [...counts].map(([label, count]) => ({ label, count, share: labelledRows ? count / labelledRows : 0 }));
    labels.sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    // A text seen with labels that only differ before canonicalisation ("1" vs "1.0") is not a conflict.
    let conflicts = 0;
    if (labelStats) {
      for (const v of t.seen.values()) {
        if (typeof v !== "string" && new Set([...v].map((k) => labelStats.canon(k, this.source))).size > 1) conflicts += 1;
      }
    }
    const tokens = Float64Array.from(t.tokens).sort();
    if (det) {
      if (labelStats.overflow) blocking.push(`${q(det.label)} has more than ${MAX_LABELS} distinct values: choose the label column`);
      else if (counts.size < 2) {
        blocking.push(`need at least 2 labels, found ${counts.size}${counts.size ? ` (${[...counts.keys()].map(q).join(", ")})` : ""}`);
      } else if (counts.size > MAX_LABELS) blocking.push(`at most ${MAX_LABELS} distinct labels, found ${counts.size}`);
      if (t.usable < MIN_LABELLED_ROWS) blocking.push(`need at least ${MIN_LABELLED_ROWS} labelled rows with text, found ${t.usable}`);
    }
    if (labels.length > 50 && labelStats && labelStats.overflow) labels = labels.slice(0, 50);
    const warnings = det ? profileWarnings({ labels, n: labelledRows, t, conflicts, truncated: this.truncated, rows: this.rows,
      cap: this.rowCap, p95: quantile(tokens, 0.95) }) : [];
    const detection = this.presetDetection || (det ? det.reasons : []);
    return {
      id: null,
      filename: this.filename,
      format: this.format,
      bytes: this.bytes,
      sha256: null,
      rows: this.rows,
      columns: [...this.columns],
      text_col: det ? det.text : null,
      label_col: det ? det.label : null,
      detection,
      labels,
      avg_tokens: t.textRows ? round1(t.charSum / t.textRows / 4) : 0,
      token_stats: { p50: round1(quantile(tokens, 0.5)), p95: round1(quantile(tokens, 0.95)), max: round1(tokens.length ? tokens[tokens.length - 1] : null) },
      duplicates: t.duplicates,
      conflicts,
      empty_text: t.empty,
      pii: { ...t.pii },
      warnings,
      uploaded_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      uploaded_by: null,
      local: true,
      weight_col: det ? det.weight : null,
      labelled_rows: labelledRows,
      usable_rows: t.usable,
      truncated: this.truncated,
      column_stats: this.columns.map((c, i) => {
        const s = this.stats[i];
        return { name: c, kind: s.kind, non_null: s.nonNull, distinct: s.overflow ? null : s.canonicalCounts(this.source).size,
          avg_chars: round1(s.avgLen) };
      }),
      blocking,
      sample: t.sample,
    };
  }
}

function profileWarnings({ labels, n, t, conflicts, truncated, rows, cap, p95 }) {
  // The first three mirror fraction_ml.scaffold.balance_warnings.
  const out = [];
  if (n < 500) out.push(`only ${n.toLocaleString("en-US")} labelled rows: expect noisy results; a few thousand examples is a better start`);
  const small = labels.filter((l) => l.count < 50).map((l) => l.label);
  if (small.length) out.push(`classes with fewer than 50 examples: ${small.join(", ")} (aim for at least a few hundred per class)`);
  const last = labels[labels.length - 1];
  if (last && last.share < 0.05) {
    out.push(`imbalanced: ${q(last.label)} is ${(last.share * 100).toFixed(1)}% of rows; class_weighting: balanced is set and max F1 / PR-AUC are `
      + "the metrics to watch");
  }
  if (t.duplicates) out.push(`${t.duplicates.toLocaleString("en-US")} rows repeat an earlier text (fraction-ml drops duplicates when it prepares the data)`);
  if (conflicts) out.push(`${conflicts.toLocaleString("en-US")} texts appear with different labels (dropped by default: data.dedupe_conflicts: drop)`);
  if (t.empty) out.push(`${t.empty.toLocaleString("en-US")} rows have no text and are ignored`);
  if (t.unlabelled) out.push(`${t.unlabelled.toLocaleString("en-US")} rows have no label and are ignored`);
  const pii = PII_KINDS.filter((k) => t.pii[k]);
  if (pii.length) {
    out.push(`possible personal data: ${pii.map((k) => `${t.pii[k].toLocaleString("en-US")} rows with ${k.replace("_", " ")}`).join(", ")}; `
      + "fraction-ml scrubs email, phone, credit card and IP addresses before training (data.pii)"
      + (t.pii.url ? ", and URLs when you add url to data.pii.scrubbers" : ""));
  }
  if (p95 !== null && p95 > 450) out.push(`5% of texts are longer than ~${Math.round(p95)} tokens: raise model.max_input_tokens (512) or they are truncated`);
  if (truncated) out.push(`only the first ${cap.toLocaleString("en-US")} rows were profiled (the file has more); the figures describe those rows`);
  else if (rows === 0) out.push("the file has no data rows");
  return out;
}

// Explicit columns, else common names, else fraction-ml init's rules: the longest average string is the
// text; a low-cardinality column (2..min(50, rows/2) values, label-like names first) is the label.
export function detectColumns(prof) {
  const cols = prof.columns;
  const n = prof.rows;
  const st = (c) => prof.stats[prof.index.get(c)];
  let { text, label } = prof.explicit;
  const reasons = [];
  for (const c of [text, label]) {
    if (c && !prof.index.has(c)) return { error: `column ${q(c)} is not in the data; columns: ${cols.join(", ")}` };
  }
  if (text && text === label) return { error: "the text and label columns must be different" };
  if (!cols.length) return { error: "the file has no columns" };
  if (n === 0) return { error: "the data file has no rows" };
  if (text) reasons.push(`text column ${q(text)}: chosen by you`);
  if (label) reasons.push(`label column ${q(label)}: chosen by you`);
  const weight = cols.find((c) => WEIGHT_NAMES.includes(c.toLowerCase()) && st(c).kind === "numeric") || null;
  if (!text) {
    const named = cols.find((c) => c !== label && TEXT_NAMES.includes(c.toLowerCase()) && st(c).kind === "string");
    if (named) {
      text = named;
      reasons.push(`text column ${q(named)}: a common name for the text column (average ${Math.round(st(named).avgLen)} characters)`);
    } else {
      let best = null;
      let bestLen = -1;
      for (const c of cols) {
        const s = st(c);
        if (c === label || s.kind !== "string") continue;
        if (s.avgLen > bestLen) {
          best = c;
          bestLen = s.avgLen;
        }
      }
      if (!best) return { error: `no text column found (no string columns in ${cols.join(", ")}): choose the text column` };
      text = best;
      reasons.push(`text column ${q(best)}: longest average string (${Math.round(bestLen)} characters)`);
    }
  }
  if (!label) {
    const limit = Math.max(2, Math.min(50, Math.floor(n / 2)));
    const distinct = (c) => (st(c).overflow ? Infinity : st(c).canonicalCounts(prof.source).size);
    const candidate = (c) => {
      const s = st(c);
      const k = distinct(c);
      return c !== text && c !== weight && k >= 2 && k <= limit && !(s.kind === "numeric" && !s.allInteger);
    };
    const named = cols.find((c) => LABEL_NAMES.includes(c.toLowerCase()) && candidate(c));
    if (named) {
      label = named;
      reasons.push(`label column ${q(named)}: ${distinct(named)} distinct values, label-like name`);
    } else {
      const scored = [];
      for (const c of cols) {
        if (!candidate(c)) continue;
        const k = distinct(c);
        let score = 1 / k + (LABEL_NAME_RE.test(c) ? 3 : 0) - (ID_NAME_RE.test(c) ? 2 : 0);
        if (st(c).avgLen > 40) score -= 1;
        scored.push([score, c, k]);
      }
      if (!scored.length) return { error: `no label column found (need a column with 2-${limit} distinct values): choose the label column` };
      scored.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      label = scored[0][1];
      reasons.push(`label column ${q(label)}: ${scored[0][2]} distinct values${LABEL_NAME_RE.test(label) ? ", label-like name" : ""}`);
    }
  }
  if (weight && weight !== text && weight !== label) reasons.push(`weight column ${q(weight)}`);
  return { text, label, weight: weight && weight !== text && weight !== label ? weight : null, reasons };
}

// ----------------------------------------------------------------------------- entry points
function runPass(opts, columns, detection) {
  const prof = new Profiler({ ...opts, textCol: columns.text, labelCol: columns.label, detection });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const hasher = opts.hash === false ? null : new Sha256();
  return { prof, decoder, hasher };
}

function decodeInto(pass, bytes, final, offset) {
  let text;
  try {
    text = final ? pass.decoder.decode() : pass.decoder.decode(bytes, { stream: true });
  } catch {
    pass.prof.fail(new ProfileError(`the file is not valid UTF-8 (near byte ${offset.toLocaleString("en-US")}): save it as UTF-8 and try again`));
    return;
  }
  if (text) pass.prof.push(text);
}

function finishPass(pass) {
  const out = pass.prof.finish();
  if (out.profile) out.profile.sha256 = pass.hasher && !pass.prof.truncated && !pass.prof.failed ? pass.hasher.hex() : null;
  return out;
}

// Profiles bytes in memory (tests, the mock API). Same rules as profileBlob.
export function profileBytes(bytes, opts = {}) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunk = opts.chunkBytes || CHUNK_BYTES;
  const format = opts.format || detectFormat(opts.filename, new TextDecoder().decode(u8.subarray(0, 4096)));
  const base = { ...opts, format, bytes: u8.length, filename: opts.filename || `data.${format}` };
  const once = (columns, detection) => {
    const pass = runPass(base, columns, detection);
    for (let off = 0; off < u8.length && !pass.prof.stopped; off += chunk) {
      const part = u8.subarray(off, off + chunk);
      if (pass.hasher) pass.hasher.update(part);
      decodeInto(pass, part, false, off);
    }
    if (!pass.prof.stopped) decodeInto(pass, null, true, u8.length);
    pass.prof.end();
    return finishPass(pass);
  };
  let out = once({ text: opts.textCol, label: opts.labelCol }, null);
  if (out.secondPass) out = once({ text: out.secondPass.text, label: out.secondPass.label }, out.secondPass.reasons);
  return out.profile;
}

export function profileText(text, opts = {}) {
  return profileBytes(new TextEncoder().encode(String(text)), opts);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// Profiles a File or Blob in the browser, reading it in chunks. onProgress({bytes, total, rows}).
// partial: true reads only what fits the row cap and ignores a cut-off last row (column sniffing).
export async function profileBlob(blob, opts = {}) {
  const chunk = opts.chunkBytes || CHUNK_BYTES;
  const head = new TextDecoder().decode(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()));
  const format = opts.format || detectFormat(opts.filename || blob.name, head);
  const base = { ...opts, format, bytes: blob.size, filename: opts.filename || blob.name || `data.${format}` };
  const once = async (columns, detection) => {
    const pass = runPass(base, columns, detection);
    let off = 0;
    for (; off < blob.size && !pass.prof.stopped; off += chunk) {
      const part = new Uint8Array(await blob.slice(off, off + chunk).arrayBuffer());
      if (pass.hasher) pass.hasher.update(part);
      decodeInto(pass, part, false, off);
      if (opts.onProgress) opts.onProgress({ bytes: Math.min(off + chunk, blob.size), total: blob.size, rows: pass.prof.rows });
      await tick();
    }
    if (!pass.prof.stopped && !opts.partial) {
      decodeInto(pass, null, true, blob.size);
      pass.prof.end();
    }
    return finishPass(pass);
  };
  let out = await once({ text: opts.textCol, label: opts.labelCol }, null);
  if (out.secondPass) out = await once({ text: out.secondPass.text, label: out.secondPass.label }, out.secondPass.reasons);
  return out.profile;
}

// Column names and the detected text/label columns from the start of a file (backend mode uses this
// to offer the column override before the upload; nothing is sent).
export async function sniffColumns(blob, opts = {}) {
  const part = blob.slice(0, 512 * 1024);
  const p = await profileBlob(part, { ...opts, filename: opts.filename || blob.name, rowCap: 5000, partial: blob.size > 512 * 1024, hash: false });
  return { format: p.format, columns: p.columns, text_col: p.text_col, label_col: p.label_col, detection: p.detection, column_stats: p.column_stats };
}
