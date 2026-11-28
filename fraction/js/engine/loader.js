// Port of src/fraction_ml/catalog/loader.py: what the estimator and recommender use from the loaded
// catalogue. The bundle already holds the loader's normalised items (and the MFU rows that
// calibrate_mfu derived), so nothing is normalised or calibrated again here.
import {
  D,
  S,
  W,
  asciiDigits,
  cpLen,
  cpSlice,
  format,
  get,
  has,
  isDict,
  maxBy,
  minBy,
  or,
  pyStr,
  rstripChars,
  sortBy,
  strip,
  truthy,
  upperFirst,
} from "./py.js";

export const OPEN_BENCHMARKS = ["mmlu_pro", "gpqa_diamond", "ifeval", "mmlu", "livecodebench", "aa_intelligence_index"];
export const BENCHMARK_LABELS = new Map([
  ["mmlu_pro", "MMLU-Pro"],
  ["gpqa_diamond", "GPQA Diamond"],
  ["ifeval", "IFEval"],
  ["mmlu", "MMLU"],
  ["livecodebench", "LiveCodeBench"],
  ["aa_intelligence_index", "AA Intelligence Index"],
  ["hle", "HLE"],
  ["lmarena_text_elo", "LMArena text Elo"],
]);
export const PRICINGS = ["on-demand", "spot", "reserved-1y", "reserved-3y", "marketplace"];
export const AA_KEY = "aa_intelligence_index";
export const AA_VERSION_DEFAULT = "v5";
export const OFFERING_UNAVAILABLE = ["closed-to-new-customers", "retired"];

// ----------------------------------------------------------------------------- coercion
const NUM_RE = new RegExp(`[-+]?${D}[\\p{Nd},]*(?:\\.${D}+)?(?:[eE][-+]?${D}+)?`, "u");

/** Numbers, numeric strings ("7.6", "~8", "1,234", "7.6B") and {value: ...} dicts. */
export function toFloat(v) {
  if (isDict(v)) v = get(v, "value");
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = NUM_RE.exec(pyStr(v));
  return m ? Number(asciiDigits(m[0]).replaceAll(",", "")) : null;
}

export function toStr(v) {
  return v === null || v === undefined ? null : pyStr(v);
}

// ----------------------------------------------------------------------------- licence text
const WS_RUN_RE = new RegExp(`${S}+`, "gu");
const LICENCE_TAG_RE = new RegExp(`\\[licen[cs]e:${S}*([^\\]]+)\\]`, "iu");
const LICENCE_KW_RE = new RegExp(`licen[cs]e|non-?commercial|(?<!${W})NC(?!${W})|revenue|(?<!${W})MAU(?!${W})|commercial`, "iu");
const BRACKETS_RE = /\[[^\]]*\]/gu;
const SENTENCE_SPLIT_RE = new RegExp(`(?<=[.;])${S}+`, "u");
const CLAUSE_SPLIT_RE = new RegExp(`,${S}+|${S}+but${S}+`, "u");
const LICENCE_PREFIX_RE = new RegExp(`^licen[cs]e${S}*:${S}*`, "iu");

export function clip(s, limit) {
  s = strip(s.replace(WS_RUN_RE, " "));
  if (cpLen(s) <= limit) return s;
  let cut = cpSlice(s, 0, limit);
  const i = cut.lastIndexOf(" ");
  if (i >= 0) cut = cut.slice(0, i);
  return rstripChars(cut, ",;:") + " ...";
}

/** Why commercial use is restricted or not allowed, from the entry's own notes (never invented). */
export function licenceRestriction(m, limit = 220) {
  const cu = get(m, "commercial_use");
  if (cu !== "restricted" && cu !== "no") return null;
  for (const k of ["licence_notes", "license_notes"]) {
    if (truthy(get(m, k))) return clip(pyStr(m[k]), limit);
  }
  const text = ["notes", "finetune_notes"].map((k) => pyStr(or(get(m, k), ""))).join(" ");
  const tag = LICENCE_TAG_RE.exec(text);
  if (tag) return clip(upperFirst(strip(tag[1])), limit);
  for (const sent of text.replace(BRACKETS_RE, " ").split(SENTENCE_SPLIT_RE)) {
    if (!LICENCE_KW_RE.test(sent)) continue;
    // keep the sentence from the first clause that mentions the licence
    const parts = strip(sent).split(CLAUSE_SPLIT_RE);
    const first = parts.findIndex((part) => LICENCE_KW_RE.test(part));
    let clause = first === 0 ? strip(sent) : parts.slice(first).join(", ");
    clause = rstripChars(strip(clause).replace(LICENCE_PREFIX_RE, ""), ";.");
    return clip(upperFirst(clause), limit);
  }
  return truthy(get(m, "license_url")) ? `see the licence terms: ${pyStr(m.license_url)}` : "see the licence terms on the model page";
}

// ----------------------------------------------------------------------------- GPUs
/** [peak dense BF16 TFLOPS, "bf16", ""] for time estimates, or [null, null, why not]. */
export function densePeak(g) {
  if (!truthy(g)) return [null, null, "GPU not in the catalogue"];
  const bf16 = toFloat(get(g, "bf16_tflops_dense"));
  if (truthy(bf16)) return [bf16, "bf16", ""];
  let why = "no dense BF16 TFLOPS figure in gpus.yaml";
  const note = toStr(get(g, "spec_notes"));
  if (truthy(note)) why += ` (${rstripChars(clip(note, 160), ".")})`;
  const fp16 = toFloat(get(g, "fp16_tflops_dense"));
  if (truthy(fp16)) {
    why += `; its ${format(fp16, "g")} TFLOPS FP16 figure is not used because the MFU ranges are relative to BF16 peaks`;
  }
  return [null, null, why];
}

const GPU_FAMILY_RE = new RegExp(`(?<!${W})(rtx${S}*(?:pro${S}*)?${D}{4}|[a-z]{1,3}${D}{1,4}[a-z]?)(?!${W})`, "u");
const WS_ALL_RE = new RegExp(`${S}+`, "gu");

/** Model token of a GPU name ("h100", "a100", "rtx4090", "l40s"), used to match MFU settings. */
const FAMILIES = new Map();

export function gpuFamily(g) {
  const text = pyStr(or(get(g, "name"), get(g, "id"), ""));
  if (!FAMILIES.has(text)) {
    let s = text.toLowerCase();
    for (const w of ["nvidia", "geforce", "tesla", "amd", "instinct"]) s = s.split(w).join(" ");
    const m = GPU_FAMILY_RE.exec(s);
    FAMILIES.set(text, m ? m[1].replace(WS_ALL_RE, "") : null);
  }
  return FAMILIES.get(text);
}

const GPU_VENDOR_WORDS = ["nvidia", "tesla", "geforce", "amd", "instinct", "radeon"];
const GPU_FORM_WORDS = ["pcie", "sxm5", "sxm4", "sxm"];

export function gpuNorm(s, keepForm = false) {
  s = pyStr(s).toLowerCase();
  for (const w of [...GPU_VENDOR_WORDS, ...(keepForm ? [] : GPU_FORM_WORDS), "gpu"]) s = s.split(w).join(" ");
  return s.replace(/[^a-z0-9]+/g, "");
}

const nPrices = (g) => {
  const p = get(g, "prices");
  return Array.isArray(p) ? p.length : 0;
};

// ----------------------------------------------------------------------------- assumptions
const DEFAULT_SOURCE = "built-in default";
const DEFAULT_K = { full: 6.0, lora: 4.0, gc_extra: 2.0 };
const DEFAULT_BYTES = { inference_bf16: 2.0, full_finetune_adamw_mixed: 16.0, lora_base_bf16: 2.0, qlora_base_4bit: 0.5 };

function defaultAssumptions() {
  return {
    k: { ...DEFAULT_K },
    k_source: Object.fromEntries(Object.keys(DEFAULT_K).map((k) => [k, DEFAULT_SOURCE])),
    k_note: {},
    k_derived: {},
    mfu: [],
    mfu_without_values: [],
    qlora_slowdown: null,
    qlora_slowdown_range: null,
    qlora_slowdown_source: null,
    qlora_slowdown_note: null,
    qlora_slowdown_derived: false,
    bytes_per_param: { ...DEFAULT_BYTES },
    bytes_source: Object.fromEntries(Object.keys(DEFAULT_BYTES).map((k) => [k, DEFAULT_SOURCE + " (dtype arithmetic)"])),
    bytes_note: {},
    bytes_derived: {},
    overhead_factor: 1.2,
    overhead_fixed_gb: 1.0,
    lora_trainable_fraction: 0.01,
    trainable_bytes_per_param: 16.0,
    overhead_source: "fraction-ml allowance (activations, CUDA context, fragmentation); set overhead in training_assumptions.yaml",
    vram_reference: [],
    throughput_benchmarks: [],
    as_of: null,
    notes: null,
    from_file: false,
  };
}

function envelope(rows, setting = null) {
  return {
    low: Math.min(...rows.map((r) => r.low)),
    high: Math.max(...rows.map((r) => r.high)),
    setting: or(setting, rows.map((r) => pyStr(get(r, "setting"))).join("; ")),
    source: [...new Set(rows.filter((r) => truthy(get(r, "source"))).map((r) => pyStr(r.source)))].join("; "),
    derived: rows.some((r) => truthy(get(r, "derived"))),
    combined: rows.length,
    purpose: rows.every((r) => get(r, "purpose") === "inference") ? "inference" : "training",
  };
}

/** The bundle's ``assumptions`` (vars(Assumptions) after load_catalog), with the dataclass defaults. */
export class Assumptions {
  constructor(raw) {
    Object.assign(this, defaultAssumptions());
    if (isDict(raw)) for (const k of Object.keys(defaultAssumptions())) if (has(raw, k)) this[k] = raw[k];
    if (!Array.isArray(this.mfu)) this.mfu = [];
    this._mfuCache = new Map();
  }

  /** MFU rows with values, relative to the BF16 peak (FP8-relative rows are documented, not used). */
  usableMfu(purpose = "training", precision = "bf16") {
    const rows = this.mfu.filter(
      (r) => isDict(r) && get(r, "low") !== null && get(r, "high") !== null && (has(r, "precision") ? r.precision : "bf16") === precision,
    );
    const training = rows.filter((r) => get(r, "purpose") !== "inference");
    if (purpose === "inference") {
      const inference = rows.filter((r) => get(r, "purpose") === "inference");
      return inference.length ? inference : training;
    }
    return training;
  }

  /** Best-matching MFU range for the method, GPU count (single / multi) and GPU model; a new object per call. */
  mfuRange(method, nGpus = 1, purpose = "training", gpu = null) {
    const scope = nGpus <= 1 ? "single" : "multi";
    const fam = truthy(gpu) ? gpuFamily(gpu) : null;
    const key = JSON.stringify([method, scope, purpose, fam]);
    if (!this._mfuCache.has(key)) this._mfuCache.set(key, this._mfuRange(method, scope, purpose, fam));
    const r = this._mfuCache.get(key);
    return r === null ? null : { ...r };
  }

  _mfuRange(method, scope, purpose, fam) {
    const rows = this.usableMfu(purpose);
    if (!rows.length) return null;
    if (rows.length === 1) return { ...rows[0] };
    const lora = method === "lora" || method === "qlora";
    const score = (r) => {
      let sc = 0;
      const m = get(r, "method");
      if (truthy(method) && m === method) sc += 4;
      else if (lora && (m === "lora" || m === "qlora")) sc += 3;
      else if (truthy(method) && m === "mixed") sc += 2;
      if (get(r, "scope") === scope) sc += 2;
      if (truthy(fam) && (or(get(r, "gpus"), []) || []).includes(fam)) sc += 1;
      return sc;
    };
    const scored = sortBy(
      rows.map((r, i) => [score(r), i, r]),
      (t) => [-t[0], t[1]],
    );
    const best = scored[0][0];
    if (best === 0) return envelope(rows, "envelope of all settings");
    const top = scored.filter((t) => t[0] === best).map((t) => t[2]);
    if (top.length === 1 && top[0].low === top[0].high) {
      const lower = scored.filter((t) => t[0] > 0 && t[0] < best).map((t) => t[0]);
      if (lower.length) {
        const next = Math.max(...lower);
        top.push(...scored.filter((t) => t[0] === next).map((t) => t[2]));
      }
    }
    return top.length === 1 ? { ...top[0] } : envelope(top);
  }
}

// ----------------------------------------------------------------------------- catalogue
const AA_NAME_RE = new RegExp(`artificial${S}*analysis[^\\n]*intelligence`, "iu");
const AA_VERSION_RE = new RegExp(`^${S}*v?(${D}+)`, "u");

const list = (v) => (Array.isArray(v) ? v : []);

/** The parts of fraction-ml's Catalog the engine uses, over one bundle (indexed once). */
export class Catalog {
  constructor(bundle) {
    this.bundle = bundle;
    this.models = list(bundle.models).filter(isDict);
    this.gpus = list(bundle.gpus).filter(isDict);
    this.offerings = list(bundle.offerings).filter(isDict);
    this.frontier = list(bundle.frontier).filter(isDict);
    this.indexes = list(bundle.indexes).filter(isDict);
    this.assumptions = new Assumptions(bundle.assumptions);
    this.aaVersion = this._aaVersion();
    this._byIdOrHf = new Map();
    this._byName = new Map();
    for (const m of this.models) {
      for (const k of [pyStr(m.id).toLowerCase(), pyStr(or(get(m, "hf_id"), "")).toLowerCase()]) {
        if (!this._byIdOrHf.has(k)) this._byIdOrHf.set(k, m);
      }
      const n = pyStr(or(get(m, "name"), "")).toLowerCase();
      if (!this._byName.has(n)) this._byName.set(n, m);
    }
    this._gpuCache = new Map();
    this._memo = new Map();
  }

  /** Per-catalogue memo for values that depend only on the catalogue. */
  memo(key, fn) {
    if (!this._memo.has(key)) this._memo.set(key, fn());
    return this._memo.get(key);
  }

  _aaVersion() {
    for (const ix of this.indexes) {
      if (AA_NAME_RE.test(pyStr(or(get(ix, "name"), "")))) {
        const m = AA_VERSION_RE.exec(pyStr(or(get(ix, "version"), "")));
        if (m) return `v${m[1]}`;
      }
    }
    return AA_VERSION_DEFAULT;
  }

  benchmarkLabel(key) {
    const label = BENCHMARK_LABELS.has(key) ? BENCHMARK_LABELS.get(key) : key;
    return key === AA_KEY ? `${label} ${this.aaVersion}` : label;
  }

  /** A model by id or HF id, else by name (case-insensitive). */
  model(key) {
    if (!truthy(key)) return null;
    const k = strip(pyStr(key)).toLowerCase();
    return this._byIdOrHf.get(k) || this._byName.get(k) || null;
  }

  /** A GPU by id or name; also tolerant names such as "A100", "H100 SXM" or "Tesla T4". A fuzzy
   * match must name the same GPU model ("L40" never resolves to the L40S). */
  gpu(key) {
    if (typeof key !== "string") return this._gpu(key);
    if (!this._gpuCache.has(key)) this._gpuCache.set(key, this._gpu(key));
    return this._gpuCache.get(key);
  }

  _gpu(key) {
    const g = this._gpuLookup(key);
    if (g === null || !truthy(key)) return g;
    const raw = strip(pyStr(key)).toLowerCase();
    if (raw === pyStr(g.id).toLowerCase() || raw === pyStr(or(get(g, "name"), "")).toLowerCase()) return g;
    const want = gpuFamily({ name: pyStr(key) });
    const got = gpuFamily(g);
    return truthy(want) && truthy(got) && want !== got ? null : g;
  }

  _gpuLookup(key) {
    if (!truthy(key)) return null;
    const raw = strip(pyStr(key)).toLowerCase();
    for (const g of this.gpus) {
      if (pyStr(g.id).toLowerCase() === raw || pyStr(or(get(g, "name"), "")).toLowerCase() === raw) return g;
    }
    for (const keepForm of [true, false]) {
      const k = gpuNorm(key, keepForm);
      if (!k) continue;
      const names = this.gpus.map((g) => [g, gpuNorm(g.id, keepForm), gpuNorm(or(get(g, "name"), ""), keepForm)]);
      // ties go to the GPU with the most price rows (the common variant, e.g. H100 SXM over PCIe)
      const exact = [];
      names.forEach(([g, i, n], pos) => {
        if (k === i || k === n) exact.push([-nPrices(g), pos, g]);
      });
      if (exact.length) return minBy(exact, (t) => [t[0], t[1]])[2];
      const hits = [];
      names.forEach(([g, i, n], pos) => {
        if (n && (n.includes(k) || i.includes(k))) hits.push([n.length - k.length, -nPrices(g), pos, g]);
      });
      if (hits.length) return minBy(hits, (t) => t.slice(0, 3))[3];
    }
    const k = gpuNorm(key);
    const inside = this.gpus.filter((g) => {
      const i = gpuNorm(g.id);
      return i && k.includes(i);
    });
    for (const g of this.gpus) {
      const n = gpuNorm(or(get(g, "name"), ""));
      if (n && k.includes(n) && !inside.includes(g)) inside.push(g);
    }
    if (inside.length) return maxBy(inside, (g) => [gpuNorm(or(get(g, "name"), g.id)).length, nPrices(g)]);
    // a longer text that names a GPU model ("Dedicated Training API, B300 288GB")
    const fam = gpuFamily({ name: pyStr(key) });
    const same = this.gpus.filter((g) => truthy(fam) && gpuFamily(g) === fam);
    return same.length ? maxBy(same, (g) => nPrices(g)) : null;
  }
}
