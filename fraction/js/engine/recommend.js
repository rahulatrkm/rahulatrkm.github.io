// Port of src/fraction_ml/catalog/recommend.py (``fraction-ml recommend``): hard filters (availability,
// licence, multilingual, hardware fit, latency budget), then a score that blends published
// capability (percentile within the catalogue) with speed and footprint, weighted by how much
// labelled data there is, minus shown penalties. Results equal RecommendResult.to_dict().
import { paramsLabel, sizeTier, smallestGpu, vramGb } from "./derive.js";
import { OPEN_BENCHMARKS, densePeak, licenceRestriction } from "./loader.js";
import { EngineError, format, get, has, or, parseDateOrdinal, pyStr, pythonSumMode, repr, round, sortBy, sum, truthy } from "./py.js";

// Used only when the catalogue has no GPU specs/MFU to estimate latency (rule of thumb).
const HEURISTIC_MAX_ACTIVE_B = [
  [50, 4.0],
  [150, 15.0],
  [500, 40.0],
];
const PENALTY = { caveat: 0.1, restricted: 0.03, thinking: 0.15, base: 0.05, serving_vram: 0.1 };
const METHOD_LABEL = new Map([
  ["lora", "LoRA"],
  ["qlora", "QLoRA"],
  ["full", "full fine-tuning"],
]);

function percentiles(cat) {
  const vals = new Map();
  for (const m of cat.models) {
    for (const [k, v] of Object.entries(or(get(m, "benchmarks"), {}))) {
      if (!OPEN_BENCHMARKS.includes(k)) continue;
      if (!vals.has(k)) vals.set(k, []);
      vals.get(k).push(v);
    }
  }
  for (const v of vals.values()) v.sort((a, b) => a - b);
  return vals;
}

/** Mean percentile rank (0-1) of the model's published scores within the catalogue. */
function capability(m, dist) {
  const ranks = [];
  for (const [k, v] of Object.entries(or(get(m, "benchmarks"), {}))) {
    const d = dist.get(k);
    if (!d || !d.length || !OPEN_BENCHMARKS.includes(k)) continue;
    let below = 0;
    let equal = 0;
    for (const x of d) {
      if (x < v) below++;
      else if (x === v) equal++;
    }
    ranks.push((below + 0.5 * equal) / d.length);
  }
  return ranks.length ? sum(ranks) / ranks.length : null;
}

/** Single-request prefill latency ~ 2 x active params x tokens / (peak x MFU) + weight bytes / bandwidth. */
function estLatencyMs(m, gpu, cat, promptTokens) {
  const peak = truthy(gpu) ? densePeak(gpu)[0] : null;
  if (!truthy(peak) || !truthy(get(m, "params_active_b"))) return null;
  const mfu = cat.assumptions.mfuRange(null, 1, "inference", gpu);
  if (mfu === null) return null;
  const mid = (mfu.low + mfu.high) / 2.0;
  const compute = (2.0 * m.params_active_b * 1e9 * promptTokens) / (peak * 1e12 * mid);
  const mem = truthy(get(gpu, "mem_bandwidth_tbs"))
    ? (or(get(m, "params_total_b"), m.params_active_b) * 2e9) / (gpu.mem_bandwidth_tbs * 1e12)
    : 0.0;
  return (compute + mem) * 1000.0;
}

/** Smallest catalogue GPU that holds the bf16 weights on one card and has the specs a latency estimate needs. */
function latencyGpu(cat, needGb) {
  const usable = cat.memo("latency-usable", () =>
    cat.gpus.filter((g) => truthy(get(g, "vram_gb")) && truthy(get(g, "mem_bandwidth_tbs")) && truthy(densePeak(g)[0])),
  );
  const fit = smallestGpu(needGb, usable);
  return fit && fit.n_gpus === 1 ? cat.gpu(fit.gpu) : null;
}

export function recommendDict(
  cat,
  latencyMs = null,
  gpu = null,
  vramGbAvail = null,
  commercialOnly = false,
  multilingual = false,
  examples = null,
  avgTokens = 300,
  method = null,
  includeUnavailable = false,
) {
  if (!cat.models.length) throw new EngineError("the model catalogue is empty (no models_*.yaml in the catalogue data directory)");
  let g = null;
  if (truthy(gpu)) {
    g = cat.gpu(gpu);
    if (g === null) {
      const known = or(cat.gpus.map((x) => pyStr(x.id)).join(", "), "none (gpus.yaml missing)");
      throw new EngineError(`unknown GPU ${repr(gpu)}; known: ${known}`);
    }
    vramGbAvail = or(vramGbAvail, get(g, "vram_gb"));
  }
  const hardware = g
    ? `${pyStr(or(get(g, "name"), g.id))} (${format(vramGbAvail, "g")} GB)`
    : truthy(vramGbAvail)
      ? `${format(vramGbAvail, "g")} GB VRAM`
      : "any hardware (no --gpu / --vram-gb given)";
  const a = cat.assumptions;
  const dist = cat.memo("percentiles", () => percentiles(cat));
  const caps = cat.memo(`capability:${pythonSumMode()}`, () => new Map());
  let wCap;
  if (examples === null) wCap = 0.5;
  else if (examples < 1000) wCap = 0.7;
  else if (examples < 50000) wCap = 0.5;
  else wCap = 0.35;
  const wSpeed = 1.0 - wCap;
  const pool = cat.models.filter((m) => truthy(get(m, "params_total_b")));
  const actives = pool.map((m) => or(get(m, "params_active_b"), m.params_total_b));
  const totals = pool.map((m) => m.params_total_b);
  const [loA, hiA] = actives.length ? [Math.log(Math.min(...actives)), Math.log(Math.max(...actives))] : [0.0, 1.0];
  const [loT, hiT] = totals.length ? [Math.log(Math.min(...totals)), Math.log(Math.max(...totals))] : [0.0, 1.0];
  const notes = [];
  let ranked = [];
  const excluded = [];
  let heuristicUsed = false;
  for (const m of pool) {
    let why = null;
    const total = m.params_total_b;
    const active = or(get(m, "params_active_b"), m.params_total_b);
    if (get(m, "status") === "unavailable" && !truthy(includeUnavailable)) {
      why = "repository unavailable on Hugging Face";
    } else if (truthy(commercialOnly) && get(m, "commercial_use") === "no") {
      why = `licence ${pyStr(or(get(m, "license"), "unknown"))} does not allow commercial use: ${pyStr(licenceRestriction(m))}`;
    } else if (truthy(multilingual) && !truthy(get(m, "multilingual"))) {
      why = "not marked multilingual";
    }
    if (why) {
      excluded.push({ id: m.id, why });
      continue;
    }
    let chosen = method;
    let need = null;
    if (truthy(vramGbAvail)) {
      for (const meth of truthy(method) ? [method] : ["lora", "qlora"]) {
        const n = vramGb(total, meth, a);
        if (n <= vramGbAvail) {
          [chosen, need] = [meth, n];
          break;
        }
      }
      if (need === null) {
        excluded.push({
          id: m.id,
          why:
            `est. ${format(vramGb(total, or(method, "qlora"), a), ".0f")} GB needed for ${pyStr(or(method, "QLoRA"))} ` +
            `> ${format(vramGbAvail, "g")} GB`,
        });
        continue;
      }
    } else {
      chosen = or(method, "lora");
      need = vramGb(total, chosen, a);
    }
    const targetGpu = g !== null ? g : cat.memo(`latency-gpu:${total}`, () => latencyGpu(cat, vramGb(total, "inference", a)));
    const lat = estLatencyMs(m, targetGpu, cat, avgTokens);
    const basis = lat !== null && truthy(targetGpu) ? `roofline on ${pyStr(or(get(targetGpu, "name"), targetGpu.id))}` : "n/a";
    if (truthy(latencyMs)) {
      if (lat !== null) {
        if (lat > latencyMs) {
          excluded.push({ id: m.id, why: `est. ${format(lat, ".0f")} ms > ${format(latencyMs, "g")} ms budget (${basis})` });
          continue;
        }
      } else {
        heuristicUsed = true;
        const rule = HEURISTIC_MAX_ACTIVE_B.find(([ms]) => latencyMs <= ms);
        const capB = rule ? rule[1] : null;
        if (capB !== null && active > capB) {
          const why = `${format(active, "g")}B active params is too large for a ${format(latencyMs, "g")} ms budget (rule of thumb)`;
          excluded.push({ id: m.id, why });
          continue;
        }
      }
    }
    if (!caps.has(m)) caps.set(m, capability(m, dist));
    const cap = caps.get(m);
    // speed (active parameters: compute per request) and footprint (total parameters: GPUs to hold it)
    const speedA = hiA > loA ? 1.0 - (Math.log(active) - loA) / (hiA - loA) : 1.0;
    const speedT = hiT > loT ? 1.0 - (Math.log(total) - loT) / (hiT - loT) : 1.0;
    const speed = 0.5 * speedA + 0.5 * speedT;
    let score = wCap * (cap !== null ? cap : 0.25) + wSpeed * speed;
    const reasons = [];
    const label = METHOD_LABEL.has(or(chosen, "lora")) ? METHOD_LABEL.get(or(chosen, "lora")) : pyStr(or(chosen, "lora"));
    if (truthy(vramGbAvail)) reasons.push(`fits ${hardware} with ${label} (est. ${format(need, ".1f")} GB)`);
    else reasons.push(`${label} needs est. ${format(need, ".1f")} GB`);
    const lic = pyStr(or(get(m, "license"), "licence unknown"));
    const cu = get(m, "commercial_use");
    if (cu === "restricted") {
      score -= PENALTY.restricted;
      const check = truthy(commercialOnly) ? "; check it allows your use" : "";
      reasons.push(`${lic}: commercial use RESTRICTED (${pyStr(licenceRestriction(m))})${check}`);
    } else if (cu === "no") {
      reasons.push(`${lic}: NON-COMMERCIAL (${pyStr(licenceRestriction(m))})`);
    } else if (cu === null) {
      reasons.push(`${lic}: commercial use not recorded in the catalogue; check the licence`);
    } else {
      reasons.push(`${lic} (commercial use: yes)`);
    }
    const tier = sizeTier(total);
    const moe = or(get(m, "params_active_b"), total) !== total ? `, ${pyStr(paramsLabel(m, "params_active_b"))}B active` : "";
    const latency = lat !== null ? `, est. ~${format(lat, ".0f")} ms/request (${basis})` : "";
    reasons.push(`${pyStr(tier)} tier, ${pyStr(paramsLabel(m))}B params${moe}${latency}`);
    const b = or(get(m, "benchmarks"), {});
    const shown = ["mmlu_pro", "ifeval", "gpqa_diamond", "aa_intelligence_index"]
      .filter((k) => has(b, k))
      .map((k) => `${cat.benchmarkLabel(k)} ${format(b[k], "g")}`);
    reasons.push(shown.length ? "published: " + shown.join(", ") : "no published scores in the catalogue");
    if (truthy(get(m, "finetune_caveat"))) {
      score -= PENALTY.caveat;
      reasons.push(`ranked lower, fine-tuning caveat: ${pyStr(m.finetune_caveat)}`);
    }
    if (get(m, "reasoning") === "thinking") {
      score -= PENALTY.thinking;
      reasons.push("thinking-only model: one-token scoring works best with non-thinking instruct models");
    }
    if (get(m, "variant") === "base") {
      score -= PENALTY.base;
      reasons.push("base (not instruct) model: weaker zero-shot baseline");
    }
    if (truthy(get(m, "gated"))) reasons.push("gated on Hugging Face: accept the licence and set HF_TOKEN");
    if (chosen === "qlora") reasons.push("QLoRA needs CUDA + bitsandbytes");
    if (truthy(vramGbAvail) && vramGb(total, "inference", a) > vramGbAvail) {
      score -= PENALTY.serving_vram;
      reasons.push(`bf16 serving needs est. ${format(vramGb(total, "inference", a), ".0f")} GB: serve on a bigger GPU or quantised`);
    }
    ranked.push({ model: m, score, method: or(chosen, "lora"), need, lat, basis, reasons });
  }
  ranked = sortBy(ranked, (r) => [-r.score, -or(parseDateOrdinal(get(r.model, "released")), 0), r.model.id]);
  if (heuristicUsed) {
    notes.push(
      "latency used a rule of thumb (no GPU specs or MFU data): <= 50 ms -> <= 4B active, <= 150 ms -> <= 15B, <= 500 ms -> <= 40B",
    );
  }
  if (examples !== null) {
    notes.push(
      `${format(examples, ",")} labelled examples: ranking weights capability ${format(wCap, ".0%")} ` +
        `and speed/footprint ${format(wSpeed, ".0%")}`,
    );
  }
  if (!truthy(vramGbAvail)) {
    notes.push("no --gpu or --vram-gb: models are not filtered by memory; pass --vram-gb to keep only models that fit your GPU");
  }
  if (truthy(commercialOnly)) {
    notes.push("--commercial-only drops non-commercial licences; restricted licences stay in the list, flagged with the restriction");
  }
  return {
    estimate: true,
    hardware,
    ranked: ranked.map((r) => ({
      id: r.model.id,
      hf_id: get(r.model, "hf_id"),
      name: get(r.model, "name"),
      score: round(r.score, 4),
      method: r.method,
      tier: sizeTier(get(r.model, "params_total_b")),
      params_total_b: get(r.model, "params_total_b"),
      params_active_b: get(r.model, "params_active_b"),
      vram_need_gb: r.need,
      est_latency_ms: r.lat,
      latency_basis: r.basis,
      license: get(r.model, "license"),
      commercial_use: get(r.model, "commercial_use"),
      reasons: r.reasons,
    })),
    excluded,
    notes,
  };
}
