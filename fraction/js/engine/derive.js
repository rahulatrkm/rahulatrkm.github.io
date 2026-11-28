// Port of src/fraction_ml/catalog/derive.py: size tier, estimated VRAM per method, GPU prices and
// the smallest GPU that fits. GB means 1e9 bytes; MoE models keep every expert in memory, so
// memory uses total parameters while compute uses active parameters.
import { EngineError, format, get, or, repr, sortBy, toPyFloat, truthy } from "./py.js";

export const METHOD_BYTES_KEY = new Map([
  ["inference", "inference_bf16"],
  ["lora", "lora_base_bf16"],
  ["qlora", "qlora_base_4bit"],
  ["full", "full_finetune_adamw_mixed"],
]);
const METHODS_TEXT = "('inference', 'qlora', 'lora', 'full')";

/** tiny < 1B <= small <= 4B < medium <= 15B < large <= 40B < xl (total parameters). */
export function sizeTier(paramsTotalB) {
  if (paramsTotalB === null || paramsTotalB === undefined) return null;
  const p = toPyFloat(paramsTotalB);
  if (p < 1) return "tiny";
  if (p <= 4) return "small";
  if (p <= 15) return "medium";
  if (p <= 40) return "large";
  return "xl";
}

/** VRAM(method) = (params x bytes_per_param + trainable state) x overhead_factor + overhead_fixed_gb */
export function vramGb(paramsTotalB, method, a) {
  if (typeof method !== "string" || !METHOD_BYTES_KEY.has(method)) {
    throw new EngineError(`method must be one of ${METHODS_TEXT}, got ${repr(method)}`);
  }
  const p = toPyFloat(paramsTotalB);
  const base = p * a.bytes_per_param[METHOD_BYTES_KEY.get(method)];
  const trainable = method === "lora" || method === "qlora" ? p * a.lora_trainable_fraction * a.trainable_bytes_per_param : 0.0;
  return (base + trainable) * a.overhead_factor + a.overhead_fixed_gb;
}

export function priceRows(gpu, pricing = "on-demand") {
  let rows = (or(get(gpu, "prices"), []) || []).filter((r) => truthy(get(r, "usd_per_gpu_hour")));
  if (truthy(pricing) && pricing !== "any") rows = rows.filter((r) => or(get(r, "pricing"), "on-demand") === pricing);
  return sortBy(rows, (r) => r.usd_per_gpu_hour);
}

export function cheapestPrice(gpu, pricing = "on-demand") {
  const rows = priceRows(gpu, pricing);
  return rows.length ? rows[0] : null;
}

/** Smallest-VRAM GPU that fits ``needGb`` on one card (ties: cheapest price). If nothing fits on
 * one card: the largest GPU and how many are needed (assumes the job can be sharded). */
export function smallestGpu(needGb, gpus, pricing = "on-demand") {
  if (needGb === null || needGb === undefined) return null;
  const sized = gpus.filter((g) => truthy(get(g, "vram_gb")));
  if (!sized.length) return null;
  const price = (g) => {
    const p = cheapestPrice(g, pricing);
    return p ? p.usd_per_gpu_hour : Infinity;
  };
  const fits = sortBy(
    sized.filter((g) => g.vram_gb >= needGb),
    (g) => [g.vram_gb, price(g), g.id],
  );
  if (fits.length) {
    const g = fits[0];
    return { gpu: g.id, name: or(get(g, "name"), g.id), vram_gb: g.vram_gb, n_gpus: 1, need_gb: needGb };
  }
  const big = sortBy(sized, (g) => [-g.vram_gb, price(g), g.id])[0];
  const n = Math.ceil(needGb / big.vram_gb);
  return { gpu: big.id, name: or(get(big, "name"), big.id), vram_gb: big.vram_gb, n_gpus: n, need_gb: needGb };
}

/** Parameter count in billions as text; "~" marks counts not read from safetensors metadata. */
export function paramsLabel(m, key = "params_total_b") {
  const v = get(m, key);
  if (v === null || (key === "params_active_b" && get(m, "arch") === "moe" && truthy(get(m, "_active_derived")))) return null;
  return truthy(get(m, "params_approx")) ? `~${format(v, "g")}` : format(v, "g");
}
