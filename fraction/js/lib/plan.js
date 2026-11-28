// Retraining plans (docs/PLATFORM_API.md, v1.1): a plan's result is plan.json (schema "fraction.plan/1"; the Rust
// planner writes "fraction.plan/1"). The dashboard reads these fields and tolerates missing ones:
//   options[]: {id, title, kind, why, steps[], assumptions[], risks[], warnings[], levers[], config_overrides{}, available,
//               estimated: {wall_hours, gpu_hours, gpu, training_usd, provider, serving_usd_per_1m, expected_quality,
//                           time_to_first_result_hours, labels?: {field: "estimate"|"measured"}}}
//   picks: {fastest, cheapest, quality | best_quality, recommended} (option ids, or {id, why})
//   learning_curve: {basis, proxy, metric, points: [{n, value}], plateau_n}, warnings[], notes[]
// A number may be a plain number, a [lo, hi] pair or {value|point, lo, hi, label|kind}.

export const PLAN_SCHEMAS = ["fraction.plan/1", "fraction.plan/1"];
export const OBJECTIVES = { balanced: "Balanced", fastest: "Fastest", cheapest: "Cheapest", quality: "Best quality" };
export const PICKS = [["recommended", "Recommended"], ["fastest", "Fastest"], ["cheapest", "Cheapest"], ["quality", "Best quality"]];
export const KIND_LABELS = { baseline: "Baseline (TF-IDF, CPU)", subset_finetune: "Fine-tune on a subset", full_finetune: "Fine-tune on all data",
  incremental: "Incremental (warm start)", encoder: "Encoder" };

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const MEASURED = new Set(["measured", "previous_run", "observed"]);

// -> {lo, hi, point, measured} or null
export function quantity(v, label = null) {
  let out = null;
  if (isNum(v)) out = { lo: v, hi: v, point: v, measured: false };
  else if (Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1])) out = { lo: Math.min(v[0], v[1]), hi: Math.max(v[0], v[1]), point: null, measured: false };
  else if (Array.isArray(v) && v.length === 1 && isNum(v[0])) out = { lo: v[0], hi: v[0], point: v[0], measured: false };
  else if (v && typeof v === "object") {
    const point = [v.point, v.value, v.mid, v.estimate].find(isNum) ?? null;
    const range = Array.isArray(v.range) ? v.range : null;
    const lo = [v.lo, v.low, range?.[0]].find(isNum) ?? point;
    const hi = [v.hi, v.high, range?.[1]].find(isNum) ?? point;
    if (isNum(lo) && isNum(hi)) out = { lo: Math.min(lo, hi), hi: Math.max(lo, hi), point, measured: false };
    const tag = String(v.label ?? v.kind ?? v.basis ?? "").toLowerCase();
    if (out && MEASURED.has(tag)) out.measured = true;
    if (out && isNum(v.measured)) out = { lo: v.measured, hi: v.measured, point: v.measured, measured: true };
  }
  if (out && label && MEASURED.has(String(label).toLowerCase())) out.measured = true;
  return out;
}

export function gpuText(g) {
  if (!g) return null;
  if (typeof g === "string") return g;
  if (typeof g !== "object") return String(g);
  const name = g.name || g.gpu_name || g.type || g.id || g.gpu || null;
  const count = isNum(g.count) ? g.count : isNum(g.gpus) ? g.gpus : null;
  if (!name) return count ? `${count} GPU${count === 1 ? "" : "s"}` : null;
  return count && count > 1 ? `${count} × ${name}` : name;
}

function list(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? x : x && (x.text || x.message || x.name) ? String(x.text || x.message || x.name) : JSON.stringify(x)));
  return [String(v)];
}

function levers(v) {
  if (!Array.isArray(v)) return [];
  return v.filter(Boolean).map((l) => (typeof l === "string" ? { name: l, saving: null, risk: null }
    : { name: String(l.name || l.id || l.lever || "lever"), saving: l.saving ?? l.savings ?? null, risk: l.risk ?? null }));
}

export function normalizeOption(o, i = 0) {
  const est = (o && (o.estimated || o.estimate)) || {};
  const labels = est.labels || est.label || {};
  const q = (key) => quantity(est[key], typeof labels === "object" ? labels[key] : null);
  const eq = est.expected_quality;
  const quality = quantity(eq, typeof labels === "object" ? labels.expected_quality : null);
  const basis = eq && typeof eq === "object" ? eq.basis || null : null;
  if (quality && basis && MEASURED.has(String(basis))) quality.measured = true;
  return {
    id: String(o?.id ?? `option-${i + 1}`),
    title: String(o?.title || KIND_LABELS[o?.kind] || o?.id || `Option ${i + 1}`),
    kind: o?.kind || null,
    available: o?.available !== false,
    why: o?.why ? String(o.why) : null,
    steps: list(o?.steps),
    assumptions: list(o?.assumptions),
    risks: list(o?.risks),
    warnings: list(o?.warnings),
    levers: levers(o?.levers),
    overrides: o && o.config_overrides && typeof o.config_overrides === "object" ? o.config_overrides : {},
    wallHours: q("wall_hours"),
    gpuHours: q("gpu_hours"),
    gpu: gpuText(est.gpu),
    trainingUsd: q("training_usd"),
    provider: est.provider ? String(est.provider) : null,
    servingPer1m: q("serving_usd_per_1m"),
    quality,
    qualityBasis: basis,
    qualityMetric: eq && typeof eq === "object" ? eq.metric || null : null,
    firstResultHours: q("time_to_first_result_hours"),
  };
}

function pickId(v) {
  if (!v) return null;
  if (typeof v === "string") return { id: v, why: null };
  if (typeof v === "object" && v.id) return { id: String(v.id), why: v.why ? String(v.why) : null };
  return null;
}

export function normalizePlan(result) {
  const r = result && typeof result === "object" ? result : {};
  const options = (Array.isArray(r.options) ? r.options : []).map(normalizeOption);
  const p = r.picks || {};
  const picks = {
    recommended: pickId(p.recommended ?? p.balanced),
    fastest: pickId(p.fastest),
    cheapest: pickId(p.cheapest),
    quality: pickId(p.quality ?? p.best_quality ?? p.best),
  };
  for (const k of Object.keys(picks)) if (picks[k] && !options.some((o) => o.id === picks[k].id)) picks[k] = null;
  const lc = r.learning_curve && typeof r.learning_curve === "object" ? r.learning_curve : null;
  return {
    schema: r.schema || null,
    known: PLAN_SCHEMAS.includes(r.schema),
    objective: r.objective || r.request?.objective || null,
    options,
    picks,
    learningCurve: lc ? { basis: lc.basis || null, proxy: lc.proxy || null, metric: lc.metric || null, plateauN: isNum(lc.plateau_n) ? lc.plateau_n : null,
      points: (Array.isArray(lc.points) ? lc.points : []).filter((x) => x && isNum(x.n) && isNum(x.value ?? x.score ?? x.metric))
        .map((x) => ({ n: x.n, value: x.value ?? x.score ?? x.metric })) } : null,
    warnings: list(r.warnings),
    notes: list(r.notes),
    summary: r.summary ? String(r.summary) : null,
  };
}

// Which picks an option has, as labels ("Recommended", "Fastest"...).
export function picksFor(plan, optionId) {
  return PICKS.filter(([k]) => plan.picks[k]?.id === optionId).map(([, label]) => label);
}

// The body of POST /projects/{pid}/plans from form values (empty strings become null).
export function planRequest(v = {}) {
  const num = (x) => (x === "" || x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x));
  const str = (x) => (x === "" || x === null || x === undefined ? null : String(x));
  return {
    objective: Object.hasOwn(OBJECTIVES, v.objective) ? v.objective : "balanced",
    gpu: str(v.gpu),
    vram_gb: str(v.gpu) ? null : num(v.vram_gb),
    deadline_hours: num(v.deadline_hours),
    budget_usd: num(v.budget_usd),
    pilot: Boolean(v.pilot),
    previous_job_id: str(v.previous_job_id),
    new_dataset_id: str(v.previous_job_id) ? str(v.new_dataset_id) : null,
  };
}
