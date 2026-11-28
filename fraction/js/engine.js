// Cost and model-picking engine of the dashboard: a dependency-free port of `fraction-ml estimate`
// (src/fraction_ml/catalog/estimate.py) and `fraction-ml recommend` (recommend.py) that runs on a catalogue
// bundle (`fraction-ml catalog bundle`, schema fraction.catalog.bundle/1) in browsers and Node 18+.
// tests/test_engine_parity.py checks it against Python on the real bundles: same keys, strings
// and booleans, floats within 1e-9 relative, and the same error messages.
//
//   import { createCatalog, estimateTraining, recommend } from "./js/engine.js";
//   const cat = createCatalog(bundle);           // once per bundle
//   estimateTraining(cat, { model: "qwen3.5-4b", examples: 100000, avgTokens: 300 });
//   recommend(cat, { vramGb: 24, commercialOnly: true });
//
// Every input problem throws EngineError with a plain message (Python's UserError text where
// Python has one). null means "the default" for options that have one.
import { estimateTrainingDict, resolveModelSize } from "./engine/estimate.js";
import { sizeTier as pySizeTier } from "./engine/derive.js";
import { Catalog, PRICINGS } from "./engine/loader.js";
import { EngineError, get, isDict, or, repr, truthy } from "./engine/py.js";
import { recommendDict } from "./engine/recommend.js";

export { EngineError };
export const ENGINE_VERSION = "1";
export const BUNDLE_SCHEMA = "fraction.catalog.bundle/1";

const SECTIONS = ["models", "gpus", "offerings", "frontier", "indexes"];

/** Index a bundle once; pass the result to the other functions. Treat the bundle as read-only. */
export function createCatalog(bundle) {
  if (!isDict(bundle)) throw new EngineError("the catalogue bundle must be a JSON object (written by fraction-ml catalog bundle)");
  if (bundle.schema !== BUNDLE_SCHEMA) {
    const schema = bundle.schema === undefined ? null : bundle.schema;
    throw new EngineError(`unsupported catalogue bundle schema ${repr(schema)}: this engine reads ${BUNDLE_SCHEMA}`);
  }
  for (const k of SECTIONS) {
    if (bundle[k] !== undefined && bundle[k] !== null && !Array.isArray(bundle[k])) throw new EngineError(`bundle.${k} must be a list`);
  }
  if (bundle.assumptions !== undefined && bundle.assumptions !== null && !isDict(bundle.assumptions)) {
    throw new EngineError("bundle.assumptions must be an object");
  }
  for (const k of ["models", "gpus"]) {
    (bundle[k] || []).forEach((item, i) => {
      if (!isDict(item) || typeof item.id !== "string" || !item.id) throw new EngineError(`bundle.${k}[${i}] has no id`);
    });
  }
  return new Catalog(bundle);
}

function requireCatalog(catalog) {
  if (!(catalog instanceof Catalog)) throw new EngineError("pass the catalogue returned by createCatalog(bundle)");
  return catalog;
}

function readOptions(fn, opts, allowed) {
  if (opts === undefined || opts === null) opts = {};
  if (!isDict(opts)) throw new EngineError(`${fn} options must be an object`);
  for (const k of Object.keys(opts)) {
    if (!allowed.includes(k)) throw new EngineError(`unknown option ${repr(k)} for ${fn}; expected one of: ${allowed.join(", ")}`);
  }
  const v = (k, dflt) => (opts[k] === undefined || opts[k] === null ? dflt : opts[k]);
  return v;
}

function number(name, value, optional = false) {
  if (optional && (value === null || value === undefined)) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new EngineError(`${name} must be a number, got ${repr(value === undefined ? null : value)}`);
  }
  return value;
}

function boolean(name, value) {
  if (typeof value !== "boolean") throw new EngineError(`${name} must be true or false, got ${repr(value)}`);
  return value;
}

function text(name, value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new EngineError(`${name} must be a string, got ${repr(value)}`);
  return value;
}

function mfuRange(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length < 1 || value.length > 2 || !value.every((x) => typeof x === "number" && Number.isFinite(x))) {
    throw new EngineError(`mfu must be [low, high] with numbers between 0 and 1, got ${repr(value)}`);
  }
  const [lo, hi] = value.length === 1 ? [value[0], value[0]] : value;
  if (!(lo > 0 && lo <= hi && hi <= 1)) throw new EngineError(`mfu needs 0 < low <= high <= 1, got ${repr(value)}`);
  return [lo, hi];
}

const ESTIMATE_OPTIONS = [
  "model",
  "examples",
  "avgTokens",
  "epochs",
  "method",
  "gpu",
  "gradCheckpointing",
  "pricing",
  "mfu",
  "qloraSlowdown",
  "tokensPerSecond",
  "apiOutputTokens",
  "serveGpu",
  "withServing",
];

/** Training time and cost estimate: exactly Python's TrainingEstimate.to_dict(). */
export function estimateTraining(catalog, options) {
  const cat = requireCatalog(catalog);
  const v = readOptions("estimateTraining", options, ESTIMATE_OPTIONS);
  const model = v("model", undefined);
  if (typeof model !== "string") {
    const got = repr(model === undefined ? null : model);
    throw new EngineError(`model must be a string: a catalogue id, HF id or name, or a size such as 7B, 500M or 30B-A3B; got ${got}`);
  }
  const examples = v("examples", undefined);
  const avgTokens = v("avgTokens", undefined);
  const epochs = v("epochs", 1);
  const checkNumbers = () => {
    number("examples", examples);
    number("avgTokens", avgTokens);
    number("epochs", epochs);
  };
  return estimateTrainingDict(
    cat,
    model,
    examples,
    avgTokens,
    epochs,
    v("method", "lora"),
    text("gpu", v("gpu", null)),
    boolean("gradCheckpointing", v("gradCheckpointing", false)),
    text("pricing", v("pricing", "on-demand")),
    mfuRange(v("mfu", null)),
    number("qloraSlowdown", v("qloraSlowdown", null), true),
    number("tokensPerSecond", v("tokensPerSecond", null), true),
    number("apiOutputTokens", v("apiOutputTokens", 5)),
    text("serveGpu", v("serveGpu", null)),
    boolean("withServing", v("withServing", true)),
    checkNumbers,
  );
}

const RECOMMEND_OPTIONS = [
  "latencyMs",
  "gpu",
  "vramGb",
  "commercialOnly",
  "multilingual",
  "examples",
  "avgTokens",
  "method",
  "includeUnavailable",
];

/** Ranked model recommendations: exactly Python's RecommendResult.to_dict(). */
export function recommend(catalog, options) {
  const cat = requireCatalog(catalog);
  const v = readOptions("recommend", options, RECOMMEND_OPTIONS);
  return recommendDict(
    cat,
    number("latencyMs", v("latencyMs", null), true),
    text("gpu", v("gpu", null)),
    number("vramGb", v("vramGb", null), true),
    boolean("commercialOnly", v("commercialOnly", false)),
    boolean("multilingual", v("multilingual", false)),
    number("examples", v("examples", null), true),
    number("avgTokens", v("avgTokens", 300)),
    v("method", null),
    boolean("includeUnavailable", v("includeUnavailable", false)),
  );
}

/** A catalogue id, HF id or name, or a size ("7B", "500M", "30B-A3B"): {label, params_total_b, params_active_b, source, id}. */
export function resolveModel(catalog, key) {
  const cat = requireCatalog(catalog);
  if (typeof key !== "string") throw new EngineError(`model must be a string, got ${repr(key === undefined ? null : key)}`);
  const s = resolveModelSize(cat, key);
  const id = s.entry ? get(s.entry, "id") : null;
  return { label: s.label, params_total_b: s.params_total_b, params_active_b: s.params_active_b, source: s.source, id };
}

/** "tiny" (< 1B) | "small" (<= 4B) | "medium" (<= 15B) | "large" (<= 40B) | "xl" | null, from total parameters in billions. */
export function sizeTier(paramsTotalB) {
  return pySizeTier(paramsTotalB);
}

/** Pricing kinds that have at least one GPU price ("on-demand", "spot", ...), in fraction-ml's order.
 * estimateTraining also accepts "any" (every row). */
export function listPricingKinds(catalog) {
  const cat = requireCatalog(catalog);
  const seen = new Set();
  for (const g of cat.gpus) {
    const rows = get(g, "prices");
    for (const r of Array.isArray(rows) ? rows : []) {
      if (truthy(get(r, "usd_per_gpu_hour"))) seen.add(String(or(get(r, "pricing"), "on-demand")));
    }
  }
  const known = PRICINGS.filter((p) => seen.has(p));
  return [...known, ...[...seen].filter((p) => !PRICINGS.includes(p)).sort()];
}
