// Port of src/fraction_ml/catalog/estimate.py (``fraction-ml estimate``): training time and cost per GPU,
// managed fine-tuning offerings and the serving estimate. Results equal TrainingEstimate.to_dict().
//
//   tokens = examples x avg_tokens x epochs
//   FLOPs  = k x active_params x tokens         k: full 6, LoRA/QLoRA 4, +2 with gradient checkpointing
//   hours  = FLOPs / (n_gpus x peak_bf16_dense x MFU)  [x QLoRA slowdown]   -> low/high from the MFU range
//   n_gpus = ceil(estimated VRAM / GPU VRAM)
//   cost   = hours x n_gpus x $/GPU-hour, per provider (cheapest and median; on-demand by default)
import { APIPricing, GPUPricing, breakEvenRpm } from "./cost.js";
import { cheapestPrice, priceRows, sizeTier, smallestGpu, vramGb } from "./derive.js";
import { OFFERING_UNAVAILABLE, densePeak } from "./loader.js";
import {
  D,
  EngineError,
  S,
  asciiDigits,
  clone,
  format,
  get,
  median,
  minBy,
  or,
  publicKeys,
  pyStr,
  repr,
  round,
  sortBy,
  strip,
  truthy,
} from "./py.js";

const SIZE_RE = new RegExp(`^${S}*(${D}+(?:\\.${D}+)?)${S}*([bBmM])${S}*$`, "u");
const MOE_RE = new RegExp(`(${D}+(?:\\.${D}+)?)${S}*[bB]${S}*-?${S}*[aA]${S}*(${D}+(?:\\.${D}+)?)${S}*[bB]`, "u");
const NAME_SIZE_RE = new RegExp(`(?<![\\p{Nd}A-Za-z.])(${D}+(?:\\.${D}+)?)${S}*([bBmM])(?![A-Za-z])`, "u");

const num = (s) => Number(asciiDigits(s));

/** A catalogue id / HF id / name, or a size such as "7B", "500M" or "30B-A3B" (MoE). */
export function resolveModelSize(cat, key) {
  const entry = cat.model(key);
  if (entry && truthy(get(entry, "params_total_b"))) {
    return {
      label: or(get(entry, "name"), entry.id),
      params_total_b: entry.params_total_b,
      params_active_b: or(get(entry, "params_active_b"), entry.params_total_b),
      source: "catalogue",
      entry,
    };
  }
  let m = SIZE_RE.exec(key);
  if (m) {
    const v = num(m[1]) / (m[2].toLowerCase() === "m" ? 1000.0 : 1.0);
    return { label: `${strip(key)} dense model`, params_total_b: v, params_active_b: v, source: `parsed from ${repr(key)}`, entry: null };
  }
  m = MOE_RE.exec(key);
  if (m) {
    const source = `parsed from ${repr(key)} (MoE total-active)`;
    return { label: key, params_total_b: num(m[1]), params_active_b: num(m[2]), source, entry: null };
  }
  const parts = key.split("/");
  m = NAME_SIZE_RE.exec(parts[parts.length - 1]);
  if (m) {
    const v = num(m[1]) / (m[2].toLowerCase() === "m" ? 1000.0 : 1.0);
    return {
      label: key,
      params_total_b: v,
      params_active_b: v,
      source: `parsed from the name ${repr(key)} (rough: check the real parameter count)`,
      entry: null,
    };
  }
  throw new EngineError(
    `unknown model ${repr(key)}: use a catalogue id or HF id (fraction-ml catalog list), or a size such as 7B, 500M or 30B-A3B`,
  );
}

// ----------------------------------------------------------------------------- GPU options
function gpuHours(o) {
  return o.hours === null ? null : [o.hours[0] * o.nGpus, o.hours[1] * o.nGpus];
}

function optionCost(o, usdPerGpuHour) {
  const gh = gpuHours(o);
  if (gh === null || usdPerGpuHour === null || usdPerGpuHour === undefined) return null;
  return [gh[0] * usdPerGpuHour, gh[1] * usdPerGpuHour];
}

function optionDict(o) {
  const g = o.gpu;
  return {
    gpu: g.id,
    gpu_name: get(g, "name"),
    vram_gb: get(g, "vram_gb"),
    bf16_tflops_dense: get(g, "bf16_tflops_dense"),
    n_gpus: o.nGpus,
    hours: o.hours === null ? null : [...o.hours],
    gpu_hours: gpuHours(o),
    not_estimated: o.whyNot,
    cheapest: clone(o.cheapest),
    cost_cheapest: optionCost(o, o.cheapest ? o.cheapest.usd_per_gpu_hour : null),
    median_usd_per_gpu_hour: o.median,
    cost_median: optionCost(o, o.median),
    prices: o.prices.map(publicKeys),
  };
}

// ----------------------------------------------------------------------------- managed offerings
/** The size-band note when the offering can fine-tune a model of this size with this method, else null. */
function offeringApplies(o, size, method) {
  const fam = method === "full" ? "full" : "lora";
  const om = or(get(o, "method"), "");
  const objective = or(get(o, "objective"), om === "dpo" ? "dpo" : om === "rl" ? "rl" : null);
  if (objective === "dpo" || objective === "rl") return null;
  const adapter = or(get(o, "adapter"), om === "lora" || om === "full" ? om : null);
  if (truthy(adapter) && adapter !== fam) return null;
  const lo = get(o, "min_params_b");
  const hi = get(o, "max_params_b");
  if (lo !== null || hi !== null) {
    if ((lo !== null && size.params_total_b < lo) || (hi !== null && size.params_total_b > hi)) return null;
    return `covers ${format(lo !== null ? lo : 0, "g")}-${hi !== null ? format(hi, "g") : "any"}B`;
  }
  const band = pyStr(or(get(o, "model_size_band"), ""));
  if (band.toLowerCase().startsWith("any")) return "any size";
  const tier = sizeTier(size.params_total_b);
  if (!band || !truthy(tier) || !band.toLowerCase().includes(tier)) return null;
  return `size band ${repr(band)}`;
}

/** The catalogue GPU a GPU-hour offering runs on, from its name ("Dedicated Training API, H100 80GB"). */
function offeringGpu(cat, o) {
  for (const text of [get(o, "offering"), get(o, "gpu"), get(o, "notes")]) {
    const g = truthy(text) ? cat.gpu(pyStr(text)) : null;
    if (g !== null) return g;
  }
  return null;
}

function managed(cat, size, method, tokens, options) {
  const out = [];
  for (const o of cat.offerings) {
    const bandNote = offeringApplies(o, size, method);
    if (bandNote === null) continue;
    let cost = null;
    let basis = null;
    let kind = null;
    if (get(o, "usd_per_mtok_trained") !== null) {
      const c = (o.usd_per_mtok_trained * tokens) / 1e6;
      cost = [c, c];
      kind = "per-token";
      basis = `$${format(o.usd_per_mtok_trained, "g")}/1M trained tokens x ${format(tokens / 1e6, ",.1f")}M tokens`;
    } else if (get(o, "usd_per_gpu_hour") !== null) {
      kind = "gpu-time";
      const g = offeringGpu(cat, o);
      const opt = options.find((x) => g !== null && x.gpu.id === g.id && gpuHours(x) !== null);
      if (opt !== undefined) {
        const gh = gpuHours(opt);
        cost = [o.usd_per_gpu_hour * gh[0], o.usd_per_gpu_hour * gh[1]];
        basis =
          `GPU-time product: $${format(o.usd_per_gpu_hour, "g")}/GPU-hour x the GPU-hours estimated above for ` +
          `${opt.nGpus}x ${pyStr(get(opt.gpu, "name"))}`;
      } else {
        basis = `$${format(o.usd_per_gpu_hour, "g")}/GPU-hour (no time estimate for its GPU)`;
      }
    }
    const minimum = get(o, "minimum_charge_usd");
    if (cost && truthy(minimum)) cost = [Math.max(cost[0], minimum), Math.max(cost[1], minimum)];
    const status = or(get(o, "status"), "available");
    out.push({
      provider: get(o, "provider"),
      offering: get(o, "offering"),
      model: clone(get(o, "model")),
      method: get(o, "method"),
      objective: get(o, "objective"),
      adapter: get(o, "adapter"),
      band: bandNote,
      status,
      available: !OFFERING_UNAVAILABLE.includes(status),
      kind,
      cost,
      basis,
      hosting_usd_per_hour: get(o, "hosting_usd_per_hour"),
      minimum_charge_usd: minimum,
      source: get(o, "source"),
      notes: clone(get(o, "notes")),
    });
  }
  // available per-token offerings first (cheapest first), then GPU-time products, unpriced ones, retired / closed ones
  return sortBy(out, (r) => [
    !r.available,
    r.cost === null,
    r.kind !== "per-token",
    (r.cost || [Infinity, Infinity])[1],
    pyStr(r.provider),
  ]);
}

// ----------------------------------------------------------------------------- serving
/** Self-hosted cost per 1M requests (bf16) and break-even RPM vs each priced frontier model. */
export function servingEstimate(cat, size, avgTokens, apiOutputTokens = 5.0, pricing = "on-demand", serveGpu = null) {
  const a = cat.assumptions;
  const need = vramGb(size.params_total_b, "inference", a);
  let g;
  let fit;
  if (truthy(serveGpu)) {
    g = cat.gpu(serveGpu);
    if (g === null) throw new EngineError(`unknown GPU ${repr(serveGpu)}; see fraction-ml catalog list --gpus`);
    fit = { gpu: g.id, n_gpus: truthy(get(g, "vram_gb")) ? Math.max(1, Math.ceil(need / g.vram_gb)) : 1 };
  } else {
    const usable = cat.gpus.filter((x) => truthy(get(x, "vram_gb")) && truthy(densePeak(x)[0]));
    const candidates = usable.filter((x) => x.vram_gb >= need && cheapestPrice(x, pricing));
    if (candidates.length) {
      g = minBy(candidates, (x) => cheapestPrice(x, pricing).usd_per_gpu_hour);
      fit = { gpu: g.id, n_gpus: 1 };
    } else {
      fit = smallestGpu(need, usable, pricing);
      g = fit ? cat.gpu(fit.gpu) : null;
    }
  }
  const [peak, , why] = densePeak(g);
  if (g === null) return null;
  if (peak === null) {
    return { gpu: g.id, gpu_name: get(g, "name"), n_gpus: fit.n_gpus, need_gb: need, note: `not estimated: ${why}` };
  }
  const mfu = a.mfuRange(null, fit.n_gpus, "inference", g);
  const price = cheapestPrice(g, pricing);
  if (mfu === null || price === null) {
    return { gpu: g.id, gpu_name: get(g, "name"), n_gpus: fit.n_gpus, need_gb: need, note: "no MFU or price data" };
  }
  const n = fit.n_gpus;
  const rps = [mfu.low, mfu.high].map((x) => (n * peak * 1e12 * x) / (2.0 * size.params_active_b * 1e9 * avgTokens));
  const hourly = price.usd_per_gpu_hour * n;
  const cost1m = rps.map((r) => (hourly / (r * 3600.0)) * 1e6);
  const rows = [];
  for (const f of cat.frontier) {
    const p = or(get(f, "price_usd_per_mtok"), {});
    if (get(p, "input") === null || get(p, "output") === null) continue;
    const api = new APIPricing({
      inputPricePer1m: p.input,
      outputPricePer1m: p.output,
      cachedInputPricePer1m: get(p, "cached_input"),
      cacheHitRate: 0.0,
      avgInputTokens: avgTokens,
      avgOutputTokens: apiOutputTokens,
    });
    const gp = new GPUPricing(hourly, rps[0]); // conservative: low throughput
    rows.push({
      model: or(get(f, "name"), f.id),
      id: f.id,
      api_cost_per_1m_requests: api.costPer1mRequests(),
      break_even_rpm: breakEvenRpm(gp, api),
    });
  }
  return {
    gpu: g.id,
    gpu_name: get(g, "name"),
    n_gpus: n,
    need_gb: need,
    usd_per_hour: hourly,
    price: clone(price),
    throughput_rps: [rps[0], rps[1]],
    cost_per_1m_requests: [cost1m[1], cost1m[0]],
    mfu: clone(mfu),
    mfu_is_training_proxy: get(mfu, "purpose") !== "inference",
    api_output_tokens: apiOutputTokens,
    frontier: sortBy(rows, (r) => r.api_cost_per_1m_requests),
  };
}

// ----------------------------------------------------------------------------- the estimate
export function estimateTrainingDict(
  cat,
  model,
  examples,
  avgTokens,
  epochs = 1.0,
  method = "lora",
  gpu = null,
  gradCheckpointing = false,
  pricing = "on-demand",
  mfu = null,
  qloraSlowdown = null,
  tokensPerSecond = null,
  apiOutputTokens = 5.0,
  serveGpu = null,
  withServing = true,
  checkNumbers = () => {},
) {
  if (method !== "lora" && method !== "qlora" && method !== "full") {
    throw new EngineError(`--method must be lora, qlora or full, got ${repr(method)}`);
  }
  checkNumbers();
  if (examples <= 0 || avgTokens <= 0 || epochs <= 0) throw new EngineError("examples, avg tokens and epochs must be > 0");
  const a = cat.assumptions;
  const size = resolveModelSize(cat, model);
  const tokens = examples * avgTokens * epochs;
  let k = method === "full" ? a.k.full : a.k.lora;
  if (truthy(gradCheckpointing)) k += a.k.gc_extra;
  const flops = k * size.params_active_b * 1e9 * tokens;
  const mem = vramGb(size.params_total_b, method, a);
  const warnings = [];
  let slow = 1.0;
  if (method === "qlora") {
    const slowV = or(qloraSlowdown, a.qlora_slowdown);
    if (slowV === null || slowV === undefined) {
      warnings.push("no QLoRA slowdown factor (training_assumptions.yaml qlora_slowdown or --qlora-slowdown): QLoRA times omitted");
      slow = NaN;
    } else {
      slow = slowV;
    }
  }
  let gpus;
  if (truthy(gpu)) {
    const g = cat.gpu(gpu);
    if (g === null) throw new EngineError(`unknown GPU ${repr(gpu)}; see \`fraction-ml catalog list --gpus\``);
    gpus = [g];
  } else {
    gpus = cat.gpus.filter((g) => truthy(get(g, "vram_gb")));
    if (truthy(tokensPerSecond)) {
      warnings.push("--tokens-per-second is a throughput measured on one GPU: pass --gpu to apply it to that GPU only");
    }
  }
  if (!gpus.length) warnings.push("no GPU specs in the catalogue (gpus.yaml): only token and FLOP counts are shown");
  let options = [];
  const skipped = [];
  let mfuUsed = null;
  for (const g of gpus) {
    const n = truthy(get(g, "vram_gb")) ? Math.max(1, Math.ceil(mem / g.vram_gb)) : 1;
    let hours = null;
    const [peak, , why] = densePeak(g);
    let whyNot = null;
    if (truthy(tokensPerSecond)) {
      const h = tokens / tokensPerSecond / 3600.0;
      hours = [h, h];
    } else if (truthy(peak)) {
      const m = truthy(mfu)
        ? { low: mfu[0], high: mfu[1], setting: "--mfu", source: "command line" }
        : a.mfuRange(method, n, "training", g);
      if (m !== null && !Number.isNaN(slow)) {
        mfuUsed = or(mfuUsed, m);
        hours = [(flops / (n * peak * 1e12 * m.high) / 3600.0) * slow, (flops / (n * peak * 1e12 * m.low) / 3600.0) * slow];
      }
    } else {
      whyNot = why;
      if (!truthy(gpu)) {
        skipped.push({ gpu: g.id, gpu_name: or(get(g, "name"), g.id), vram_gb: get(g, "vram_gb"), reason: why });
        continue;
      }
      const label = pyStr(or(get(g, "name"), g.id));
      warnings.push(`no time or cost estimate on ${label}: ${why}. Measure a short run and pass --tokens-per-second`);
    }
    const rows = priceRows(g, pricing);
    const med = rows.length ? median(rows.map((r) => r.usd_per_gpu_hour)) : null;
    options.push({ gpu: g, nGpus: n, hours, prices: rows, cheapest: rows.length ? rows[0] : null, median: med, whyNot });
  }
  if (!truthy(mfu) && !truthy(tokensPerSecond) && a.mfuRange(method, 1) === null) {
    warnings.push("no MFU ranges in training_assumptions.yaml: pass --mfu LOW-HIGH or --tokens-per-second to get times and costs");
  }
  // cheapest first; on a tie prefer fewer GPUs (no sharding), then the faster option
  options = sortBy(options, (o) => [
    o.cheapest && o.hours ? round(optionCost(o, o.cheapest.usd_per_gpu_hour)[1], 6) : Infinity,
    o.nGpus,
    o.hours ? o.hours[1] : Infinity,
    o.gpu.id,
  ]);
  const e = {
    size,
    method,
    examples: Math.trunc(examples),
    avgTokens,
    epochs,
    gradCheckpointing,
    tokens,
    k,
    flops,
    mem,
    mfu: mfuUsed,
    qloraSlowdown: Number.isNaN(slow) ? null : method === "qlora" ? slow : null,
    pricing,
    options,
    tokensPerSecond,
    skipped,
    warnings,
  };
  e.managed = managed(cat, size, method, tokens, options);
  e.serving = truthy(withServing) ? servingEstimate(cat, size, avgTokens, apiOutputTokens, pricing, serveGpu) : null;
  e.assumptions = assumptionLines(cat, e);
  return toDict(e);
}

function managedCheapest(rows) {
  const priced = rows.filter((o) => truthy(o.available) && truthy(o.cost) && o.kind === "per-token");
  return priced.length ? minBy(priced, (o) => [o.cost[1], o.cost[0]]) : null;
}

function cheapestFitting(options) {
  const cands = options.filter((o) => o.cheapest && o.hours);
  if (!cands.length) return null;
  return minBy(cands, (o) => [round(o.nGpus * o.cheapest.usd_per_gpu_hour, 6), o.nGpus, o.hours[1], o.gpu.id]);
}

function best(options) {
  const priced = options.filter((o) => optionCost(o, o.cheapest ? o.cheapest.usd_per_gpu_hour : null) !== null);
  if (priced.length) return priced[0]; // options are sorted: cheapest, then fewer GPUs, then faster
  const timed = options.filter((o) => o.hours);
  if (timed.length) return minBy(timed, (o) => [o.hours[1], o.nGpus]);
  return options.length ? options[0] : null;
}

function toDict(e) {
  const b = best(e.options);
  const cf = cheapestFitting(e.options);
  const mc = managedCheapest(e.managed);
  const m = e.size;
  return {
    estimate: true,
    model: {
      label: m.label,
      id: m.entry ? get(m.entry, "id") : null,
      params_total_b: m.params_total_b,
      params_active_b: m.params_active_b,
      source: m.source,
      tier: sizeTier(m.params_total_b),
    },
    method: e.method,
    examples: e.examples,
    avg_tokens: e.avgTokens,
    epochs: e.epochs,
    gradient_checkpointing: e.gradCheckpointing,
    tokens: e.tokens,
    k: e.k,
    flops: e.flops,
    memory_gb: e.mem,
    mfu: clone(e.mfu),
    qlora_slowdown: e.qloraSlowdown,
    pricing: e.pricing,
    tokens_per_second: e.tokensPerSecond,
    best: b ? optionDict(b) : null,
    cheapest_fitting: cf ? optionDict(cf) : null,
    options: e.options.map(optionDict),
    not_estimated: e.skipped,
    managed: e.managed,
    managed_cheapest: mc ? clone(mc) : null,
    serving: e.serving,
    assumptions: e.assumptions,
    warnings: e.warnings,
  };
}

function assumptionLines(cat, e) {
  const a = cat.assumptions;
  const lines = [
    `k (FLOPs per parameter per token): full ${format(a.k.full, "g")} [${pyStr(a.k_source.full)}], LoRA/QLoRA ${format(a.k.lora, "g")} ` +
      `[${pyStr(a.k_source.lora)}], gradient checkpointing +${format(a.k.gc_extra, "g")} [${pyStr(a.k_source.gc_extra)}]`,
  ];
  const key = { lora: "lora_base_bf16", qlora: "qlora_base_4bit", full: "full_finetune_adamw_mixed" }[e.method];
  lines.push(
    `memory: ${format(a.bytes_per_param[key], "g")} bytes/param for the ${e.method} base [${pyStr(a.bytes_source[key])}]` +
      (e.method !== "full"
        ? ` + ${format(a.lora_trainable_fraction, ".0%")} trainable params x ${format(a.trainable_bytes_per_param, "g")} bytes`
        : "") +
      `, then x${format(a.overhead_factor, "g")} + ${format(a.overhead_fixed_gb, "g")} GB allowance [${pyStr(a.overhead_source)}]`,
  );
  if (truthy(e.mfu)) {
    lines.push(
      `MFU ${format(e.mfu.low, ".0%")}-${format(e.mfu.high, ".0%")} (${pyStr(get(e.mfu, "setting"))}) ` +
        `[${pyStr(or(get(e.mfu, "source"), "n/a"))}]`,
    );
  }
  if (e.method === "qlora" && truthy(e.qloraSlowdown)) {
    lines.push(`QLoRA slowdown x${format(e.qloraSlowdown, "g")} [${pyStr(or(a.qlora_slowdown_source, "command line"))}]`);
  }
  if (truthy(e.tokensPerSecond)) lines.push(`time from your measured throughput: ${format(e.tokensPerSecond, ",.0f")} training tokens/s`);
  lines.push("GPU prices: the gpus.yaml rows for the chosen pricing, each with its as_of date and source (see docs/TRAINING_COST.md)");
  lines.push("cost assumes linear scaling across GPUs and ignores storage, data transfer, idle time and failed runs");
  return lines;
}
