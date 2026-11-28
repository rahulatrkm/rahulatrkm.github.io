// Helpers over the catalogue bundle (schema fraction.catalog.bundle/1). Pure; no engine needed, so the
// explore pages keep working when js/engine.js does not load.

export const TIERS = ["tiny", "small", "medium", "large", "xl"];
export const TIER_LABELS = { tiny: "Tiny (<1B)", small: "Small (1–4B)", medium: "Medium (4–15B)", large: "Large (15–40B)", xl: "XL (>40B)" };
export const OPEN_BENCHMARKS = ["mmlu_pro", "gpqa_diamond", "ifeval", "mmlu", "livecodebench", "aa_intelligence_index"];
export const PRICINGS = ["on-demand", "spot", "reserved-1y", "reserved-3y", "marketplace"];

export const SECTION_LABELS = {
  models_small_medium: "Open models (small and medium)",
  models_large: "Open models (large)",
  gpus: "GPUs and prices",
  managed_finetuning: "Managed fine-tuning",
  training_assumptions: "Training assumptions",
  evidence: "Studies and guidance",
  frontier_models: "Frontier models",
  leaderboard: "Leaderboards",
  watchlist: "Discovery watchlist",
  candidates: "Discovered candidates",
};

export const GUIDANCE_TOPICS = {
  examples_needed: "How many examples you need",
  data_quality: "Data quality",
  when_it_helps: "When fine-tuning helps",
  when_it_doesnt: "When it does not help",
  lora_vs_full: "LoRA or full fine-tuning",
  distillation: "Distillation from a bigger model",
  rl_finetuning: "Reinforcement fine-tuning",
};

// fraction_ml.catalog.derive.size_tier
export function tierOf(paramsTotalB) {
  if (typeof paramsTotalB !== "number" || !Number.isFinite(paramsTotalB)) return null;
  if (paramsTotalB < 1) return "tiny";
  if (paramsTotalB <= 4) return "small";
  if (paramsTotalB <= 15) return "medium";
  if (paramsTotalB <= 40) return "large";
  return "xl";
}

export function findModel(bundle, key) {
  if (!bundle || !key) return null;
  const k = String(key).trim().toLowerCase();
  return (bundle.models || []).find((m) => String(m.id).toLowerCase() === k || String(m.hf_id || "").toLowerCase() === k) || null;
}

export function findGpu(bundle, key) {
  if (!bundle || !key) return null;
  const k = String(key).toLowerCase();
  return (bundle.gpus || []).find((g) => g.id.toLowerCase() === k) || null;
}

export function benchmarkLabel(bundle, key) {
  const labels = bundle?.labels?.benchmarks || {};
  if (labels[key]) return labels[key];
  return String(key).replace(/_/g, " ");
}

// Benchmark keys with labels that appear in a collection, in the catalogue's preferred order.
export function benchmarkKeys(bundle, collection = "models") {
  const labels = Object.keys(bundle?.labels?.benchmarks || {});
  const present = new Set();
  for (const m of bundle?.[collection] || []) for (const k of Object.keys(m.benchmarks || {})) present.add(k);
  const order = ["mmlu_pro", "gpqa_diamond", "ifeval", "mmlu", "livecodebench", "hle", "aa_intelligence_index", "lmarena_text_elo"];
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  return labels.filter((k) => present.has(k)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function isPercentBenchmark(key) {
  return key !== "lmarena_text_elo";
}

// fraction_ml.catalog.loader.licence_restriction: why commercial use is restricted, from the entry's own notes.
export function licenceRestriction(m, limit = 220) {
  const cu = m?.commercial_use;
  if (cu !== "restricted" && cu !== "no") return null;
  const clip = (s) => {
    const t = String(s).replace(/\s+/g, " ").trim();
    if (t.length <= limit) return t;
    const cut = t.slice(0, limit);
    return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : limit).replace(/[,;:]+$/, "")} ...`;
  };
  for (const k of ["licence_notes", "license_notes"]) if (m[k]) return clip(m[k]);
  const text = ["notes", "finetune_notes"].map((k) => String(m[k] || "")).join(" ");
  const tag = /\[licen[cs]e:\s*([^\]]+)\]/i.exec(text);
  if (tag) {
    const t = tag[1].trim();
    return clip(t[0].toUpperCase() + t.slice(1));
  }
  const kw = /licen[cs]e|non-?commercial|\bNC\b|revenue|\bMAU\b|commercial/i;
  for (const sent of text.replace(/\[[^\]]*\]/g, " ").split(/(?<=[.;])\s+/)) {
    if (!kw.test(sent)) continue;
    const parts = sent.trim().split(/,\s+|\s+but\s+/);
    const first = parts.findIndex((p) => kw.test(p));
    let clause = first === 0 ? sent.trim() : parts.slice(first).join(", ");
    clause = clause.trim().replace(/^licen[cs]e\s*:\s*/i, "").replace(/[;.]+$/, "");
    return clip(clause[0].toUpperCase() + clause.slice(1));
  }
  return m.license_url ? `see the licence terms: ${m.license_url}` : "see the licence terms on the model page";
}

export function modelSearchText(m) {
  return [m.id, m.hf_id, m.name, m.family, m.developer].filter(Boolean).join(" ").toLowerCase();
}

// filters: {q, tier: [..], commercial, license, developer, family, multilingual: yes|no|unknown,
//           reasoning, modality, minContext (K), status: available|unavailable, arch}
export function filterModels(models, f = {}) {
  const q = String(f.q || "").trim().toLowerCase();
  const tiers = f.tier && f.tier.length ? new Set(f.tier) : null;
  return (models || []).filter((m) => {
    if (q && !q.split(/\s+/).every((w) => modelSearchText(m).includes(w))) return false;
    if (tiers && !tiers.has(tierOf(m.params_total_b))) return false;
    if (f.commercial && m.commercial_use !== f.commercial) return false;
    if (f.license && m.license !== f.license) return false;
    if (f.developer && m.developer !== f.developer) return false;
    if (f.family && m.family !== f.family) return false;
    if (f.multilingual) {
      const v = m.multilingual === true ? "yes" : m.multilingual === false ? "no" : "unknown";
      if (v !== f.multilingual) return false;
    }
    if (f.reasoning && m.reasoning !== f.reasoning) return false;
    if (f.modality && !(m.modalities || []).includes(f.modality)) return false;
    if (f.minContext && !(typeof m.context_k === "number" && m.context_k >= f.minContext)) return false;
    if (f.status === "unavailable" && m.status !== "unavailable") return false;
    if (f.status === "available" && m.status === "unavailable") return false;
    if (f.arch && m.arch !== f.arch) return false;
    return true;
  });
}

export function distinct(items, get) {
  const out = new Set();
  for (const x of items || []) {
    const v = get(x);
    if (Array.isArray(v)) v.forEach((y) => y !== null && y !== undefined && out.add(y));
    else if (v !== null && v !== undefined && v !== "") out.add(v);
  }
  return [...out].sort((a, b) => String(a).localeCompare(String(b)));
}

// fraction_ml.catalog.derive.price_rows / cheapest_price / median_price
export function priceRows(gpu, pricing = "on-demand") {
  let rows = (gpu?.prices || []).filter((r) => typeof r.usd_per_gpu_hour === "number" && r.usd_per_gpu_hour > 0);
  if (pricing && pricing !== "any") rows = rows.filter((r) => (r.pricing || "on-demand") === pricing);
  return rows.sort((a, b) => a.usd_per_gpu_hour - b.usd_per_gpu_hour);
}

export function cheapestPrice(gpu, pricing = "on-demand") {
  return priceRows(gpu, pricing)[0] || null;
}

export function medianPrice(gpu, pricing = "on-demand") {
  const v = priceRows(gpu, pricing).map((r) => r.usd_per_gpu_hour);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function pricingKinds(bundle) {
  const present = new Set();
  for (const g of bundle?.gpus || []) for (const p of g.prices || []) present.add(p.pricing || "on-demand");
  return [...PRICINGS.filter((p) => present.has(p)), ...[...present].filter((p) => !PRICINGS.includes(p)).sort()];
}

export function allPriceRows(bundle) {
  const out = [];
  for (const g of bundle?.gpus || []) for (const p of g.prices || []) out.push({ ...p, gpu: g.id, gpu_name: g.name || g.id, vram_gb: g.vram_gb });
  return out;
}

// Studies with a numeric before and after: classification first, then the newest.
export function headlineStudies(bundle, n = 3) {
  const num = (x) => typeof x === "number" && Number.isFinite(x);
  return (bundle?.studies || []).filter((s) => num(s.before) && num(s.after) && s.after > s.before)
    .sort((a, b) => (a.task_type === "classification" ? 0 : 1) - (b.task_type === "classification" ? 0 : 1)
      || String(b.published || "").localeCompare(String(a.published || "")) || a.id.localeCompare(b.id))
    .slice(0, n);
}

// Scores on a 0-1 scale are shown x100 next to percentage scores.
export function asPercent(study) {
  const vals = [study.before, study.after, study.frontier_score].filter((x) => typeof x === "number");
  const scale = vals.length && vals.every((x) => x <= 1) ? 100 : 1;
  const f = (x) => (typeof x === "number" ? x * scale : null);
  return { before: f(study.before), after: f(study.after), frontier: f(study.frontier_score), scaled: scale === 100 };
}

export function topByBenchmark(items, key, n = 3) {
  return (items || []).filter((m) => typeof m.benchmarks?.[key] === "number")
    .sort((a, b) => b.benchmarks[key] - a.benchmarks[key] || String(a.name).localeCompare(String(b.name))).slice(0, n);
}

// One row per benchmark that both frontier and open models report: the best of each and the gap.
export function frontierVsOpen(bundle) {
  const keys = benchmarkKeys(bundle, "frontier").filter((k) => (bundle.models || []).some((m) => typeof m.benchmarks?.[k] === "number"));
  return keys.map((key) => {
    const frontier = topByBenchmark(bundle.frontier, key, 3);
    const open = topByBenchmark(bundle.models, key, 3);
    const fb = frontier[0]?.benchmarks[key] ?? null;
    const ob = open[0]?.benchmarks[key] ?? null;
    return { key, label: benchmarkLabel(bundle, key), frontier, open, bestFrontier: fb, bestOpen: ob,
      gap: fb !== null && ob !== null ? fb - ob : null };
  });
}

// $ per 1M classification requests from per-token prices (prompt tokens in, a few tokens out).
export function apiCostPer1M(f, inTokens = 300, outTokens = 5) {
  const p = f?.price_usd_per_mtok || {};
  if (typeof p.input !== "number" || typeof p.output !== "number") return null;
  return inTokens * p.input + outTokens * p.output;
}

export function offeringUnavailable(o) {
  return o?.status === "retired" || o?.status === "closed-to-new-customers";
}

export function bundleInfo(bundle) {
  if (!bundle) return null;
  return { schema: bundle.schema, generated_at: bundle.generated_at, fraction_ml_version: bundle.fraction_ml_version, public: bundle.public,
    snapshot: bundle.snapshot || null };
}
