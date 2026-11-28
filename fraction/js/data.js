// Loading the app configuration, the catalogue bundle and the estimator engine.

export const DEFAULT_APP_CONFIG = { mode: "static", api_base: null, auth: "api-key" };
export const STATIC_BUNDLE_URL = "data/catalog.json";
export const BUNDLE_SCHEMA = "fraction.catalog.bundle/1";
export const ENGINE_INTERFACE = "1";

const SECTIONS = ["models", "gpus", "offerings", "frontier", "studies", "guidance", "indexes", "data_sources", "price_sources"];

// app-config.json at the site root selects static or backend mode; a missing file means static.
export async function loadAppConfig(fetchImpl = (...a) => globalThis.fetch(...a), url = "app-config.json") {
  try {
    const res = await fetchImpl(url, { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return { ...DEFAULT_APP_CONFIG, source: "default" };
    return normalizeAppConfig(await res.json());
  } catch {
    return { ...DEFAULT_APP_CONFIG, source: "default" };
  }
}

export function normalizeAppConfig(c) {
  const mode = c && c.mode === "backend" ? "backend" : "static";
  const auth = c && ["api-key", "header", "none"].includes(c.auth) ? c.auth : "api-key";
  const apiBase = c && typeof c.api_base === "string" && c.api_base.trim() ? c.api_base.trim() : null;
  return { mode, api_base: mode === "backend" ? apiBase || "/api/v1" : apiBase, auth, source: "file" };
}

// Throws a plain-words error when the document is not a catalogue bundle; fills missing sections.
export function checkBundle(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("the catalogue is not a JSON object");
  const schema = String(b.schema || "");
  if (!schema.startsWith("fraction.catalog.bundle/")) throw new Error(`not a catalogue bundle (schema ${JSON.stringify(schema || null)})`);
  if (schema !== BUNDLE_SCHEMA) throw new Error(`catalogue schema ${schema} is not supported (this dashboard reads ${BUNDLE_SCHEMA})`);
  for (const k of SECTIONS) if (!Array.isArray(b[k])) b[k] = [];
  b.labels = b.labels && typeof b.labels === "object" ? b.labels : {};
  b.labels.benchmarks = b.labels.benchmarks || {};
  b.as_of = b.as_of || {};
  b.counts = b.counts || {};
  b.redacted = Array.isArray(b.redacted) ? b.redacted : [];
  return b;
}

export async function loadStaticBundle(fetchImpl = (...a) => globalThis.fetch(...a), url = STATIC_BUNDLE_URL) {
  let res;
  try {
    res = await fetchImpl(url, { cache: "no-cache", credentials: "same-origin" });
  } catch (e) {
    throw new Error(`the catalogue file ${url} could not be loaded (${e.message})`);
  }
  if (!res.ok) {
    throw new Error(`the catalogue file ${url} could not be loaded (HTTP ${res.status}). The site build writes it with `
      + "`fraction-ml catalog bundle --public --out web/data/catalog.json`.");
  }
  let b;
  try {
    b = await res.json();
  } catch {
    throw new Error(`the catalogue file ${url} is not valid JSON`);
  }
  return checkBundle(b);
}

// The engine is optional: when js/engine.js is missing or broken, the rest of the dashboard works.
export async function loadEngine(importer = () => import("./engine.js")) {
  try {
    const mod = await importer();
    const missing = ["createCatalog", "estimateTraining", "recommend"].filter((k) => typeof mod[k] !== "function");
    if (missing.length) throw new Error(`js/engine.js does not export ${missing.join(", ")}`);
    const warning = mod.ENGINE_VERSION === ENGINE_INTERFACE ? null
      : `js/engine.js reports interface version ${JSON.stringify(mod.ENGINE_VERSION ?? null)}; this dashboard was written for version ${ENGINE_INTERFACE}`;
    return { engine: mod, error: null, warning };
  } catch (e) {
    return { engine: null, error: e && e.message ? e.message : String(e) };
  }
}
