// Port of the parts of src/fraction_ml/cost.py the serving estimate uses: per-token API pricing,
// a flat-rate GPU fleet and the break-even request rate between them.
const MINUTES_PER_HOUR = 60.0;

export class APIPricing {
  constructor({
    inputPricePer1m,
    outputPricePer1m,
    cachedInputPricePer1m = null,
    cacheHitRate = 0.0,
    avgInputTokens = 500.0,
    avgOutputTokens = 5.0,
  }) {
    this.input = inputPricePer1m;
    this.output = outputPricePer1m;
    this.cachedInput = cachedInputPricePer1m;
    this.cacheHitRate = cacheHitRate;
    this.avgInputTokens = avgInputTokens;
    this.avgOutputTokens = avgOutputTokens;
  }

  costPerRequest() {
    const h = Math.min(Math.max(this.cacheHitRate, 0.0), 1.0);
    const cached = this.cachedInput === null || this.cachedInput === undefined ? this.input : this.cachedInput;
    const effIn = (1 - h) * this.input + h * cached;
    return (this.avgInputTokens * effIn + this.avgOutputTokens * this.output) / 1e6;
  }

  costPer1mRequests() {
    return this.costPerRequest() * 1e6;
  }
}

export class GPUPricing {
  constructor(gpuHourlyUsd, throughputRpsPerGpu, minGpus = 1) {
    this.gpuHourlyUsd = gpuHourlyUsd;
    this.throughputRpsPerGpu = throughputRpsPerGpu;
    this.minGpus = minGpus;
  }
}

/** Smallest RPM at which self-hosting is no more expensive than the API, or null when the API
 * is always cheaper (walks the GPU-count steps and finds the first crossing). */
export function breakEvenRpm(gpu, api) {
  const c = api.costPerRequest();
  if (c <= 0) return null;
  const perGpuCapacityRpm = gpu.throughputRpsPerGpu * 60.0;
  if (c * perGpuCapacityRpm * MINUTES_PER_HOUR < gpu.gpuHourlyUsd - 1e-12) return null;
  let n = Math.max(1, Math.trunc(gpu.minGpus));
  for (let i = 0; i < 100000; i++) {
    const rpmCross = (n * gpu.gpuHourlyUsd) / (c * MINUTES_PER_HOUR);
    const lo = n > gpu.minGpus ? (n - 1) * perGpuCapacityRpm : 0.0;
    const hi = n * perGpuCapacityRpm;
    if (lo <= rpmCross && rpmCross <= hi + 1e-9) return rpmCross;
    if (rpmCross < lo) return lo;
    n += 1;
  }
  return null;
}
