// #/cost : training cost estimate (the engine's estimateTraining, a port of `fraction-ml estimate`).

import { html, raw, extLink } from "../lib/html.js";
import { fmtMoney, fmtRate, fmtHours, fmtRange, fmtPair, fmtGb, fmtCompact, fmtFlops, fmtInt, fmtNum, fmtPct, fmtParams, DASH } from "../lib/format.js";
import { numParam, boolParam } from "../router.js";
import { pricingKinds, TIER_LABELS } from "../lib/catalog.js";
import { barChart } from "../lib/charts.js";
import { pageHeader, href, needsBundle, engineNotice, engineVersionNote, notice, kpis, statusBadge, badge } from "./common.js";

export const title = "Training cost";
export const METHODS = [["lora", "LoRA"], ["qlora", "QLoRA (4-bit)"], ["full", "Full fine-tuning"]];

function parseMfu(s) {
  if (!s) return null;
  const parts = String(s).split(/[-,–\s]+/).map(Number).filter((x) => Number.isFinite(x));
  if (!parts.length) return null;
  const [lo, hi] = parts.length === 1 ? [parts[0], parts[0]] : parts;
  return lo > 0 && lo <= hi && hi <= 1 ? [lo, hi] : null;
}

export function costParams(query) {
  const method = METHODS.some(([m]) => m === query.method) ? query.method : "lora";
  return {
    model: String(query.model || "").trim(),
    examples: numParam(query, "examples", null, { min: 1, integer: true }),
    avgTokens: numParam(query, "tokens", null, { min: 1 }),
    epochs: numParam(query, "epochs", 1, { min: 0.01, max: 1000 }),
    method,
    gpu: query.gpu || null,
    gradCheckpointing: boolParam(query, "gc"),
    pricing: query.pricing || "on-demand",
    mfu: parseMfu(query.mfu),
    tokensPerSecond: numParam(query, "tps", null, { min: 0.001 }),
    qloraSlowdown: numParam(query, "qs", null, { min: 1 }),
    apiOutputTokens: numParam(query, "out", 5, { min: 0 }),
    serveGpu: query.serve || null,
  };
}

// Runs the engine once per distinct input (kept in state.page while the route stays the same).
export function runEstimate(state, params) {
  const key = JSON.stringify(params);
  if (state.page.costKey === key) return state.page.costResult;
  let result;
  try {
    result = { estimate: state.engine.estimateTraining(state.catalog, { ...params, withServing: true }) };
  } catch (e) {
    result = { error: e, userError: Boolean(state.engine.EngineError && e instanceof state.engine.EngineError) };
  }
  state.page.costKey = key;
  state.page.costResult = result;
  return result;
}

function money(pair) {
  return fmtPair(pair, fmtMoney);
}

function hours(pair) {
  return fmtPair(pair, fmtHours);
}

function priceCell(p) {
  if (!p) return DASH;
  return html`${fmtRate(p.usd_per_gpu_hour)}/h <span class="sub">${p.provider}${p.as_of ? `, ${p.as_of}` : ""}${p.source ? html` · ${extLink(p.source, "source")}` : ""}</span>`;
}

function optionLine(o) {
  if (!o) return "none";
  return `${o.n_gpus}× ${o.gpu_name}: ${hours(o.hours)}, ${money(o.cost_cheapest)}${o.cheapest ? ` at ${o.cheapest.provider}` : ""}`;
}

export function estimateView(e, { idPrefix = "est", compact = false } = {}) {
  const m = e.model || {};
  const serving = e.serving;
  const frontier = serving?.frontier || [];
  const managed = e.managed || [];
  const cheapestManaged = e.managed_cheapest;
  const sameManaged = (o) => cheapestManaged && o.provider === cheapestManaged.provider && o.offering === cheapestManaged.offering;
  const summary = html`${kpis([
    { value: fmtGb(e.memory_gb), label: `GPU memory for ${e.method === "qlora" ? "QLoRA" : e.method === "full" ? "full fine-tuning" : "LoRA"}` },
    { value: fmtCompact(e.tokens), label: "training tokens", note: `${fmtInt(e.examples)} × ${fmtNum(e.avg_tokens, 0)} × ${fmtNum(e.epochs, 2)} epochs` },
    { value: fmtFlops(e.flops), label: "FLOPs", note: `k = ${fmtNum(e.k, 1)} per parameter per token` },
    { value: e.best ? money(e.best.cost_cheapest) : "n/a", label: "best option", note: e.best ? `${e.best.n_gpus}× ${e.best.gpu_name}, ${hours(e.best.hours)}` : null },
    { value: e.cheapest_fitting ? money(e.cheapest_fitting.cost_cheapest) : "n/a", label: "cheapest GPU that fits",
      note: e.cheapest_fitting ? `${e.cheapest_fitting.n_gpus}× ${e.cheapest_fitting.gpu_name}, ${hours(e.cheapest_fitting.hours)}` : null },
    { value: cheapestManaged ? money(cheapestManaged.cost) : "n/a", label: "cheapest managed offering", note: cheapestManaged ? cheapestManaged.provider : null },
  ])}`;
  const modelLine = html`<p><strong>${m.label}</strong>: ${fmtParams(m.params_total_b)} total${m.params_active_b && m.params_active_b !== m.params_total_b
    ? `, ${fmtParams(m.params_active_b)} active` : ""}${m.tier ? `, ${TIER_LABELS[m.tier] || m.tier}` : ""} <span class="meta">(${m.source}${m.id ? `, ${m.id}` : ""})</span>.
Pricing: ${e.pricing}. ${e.tokens_per_second ? `Measured throughput ${fmtNum(e.tokens_per_second, 0)} tokens/s.` : ""}
${e.qlora_slowdown ? `QLoRA slowdown ×${fmtNum(e.qlora_slowdown, 2)}.` : ""}</p>`;
  if (compact) {
    return html`${modelLine}${summary}${(e.warnings || []).length ? notice("warning", html`<ul>${e.warnings.map((w) => html`<li>${w}</li>`)}</ul>`) : ""}`;
  }
  return html`<div class="estimate" id="${idPrefix}">
${modelLine}
${summary}
${(e.warnings || []).length ? notice("warning", html`<ul>${e.warnings.map((w) => html`<li>${w}</li>`)}</ul>`, { title: "Warnings" }) : ""}
<section aria-labelledby="${idPrefix}-opts"><h2 id="${idPrefix}-opts">GPU options</h2>
<p>Best: ${optionLine(e.best)}. Cheapest to rent: ${optionLine(e.cheapest_fitting)}.</p>
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-opts-cap"><table class="data">
<caption id="${idPrefix}-opts-cap">Training time and cost per GPU type (ranges come from the MFU range)</caption>
<thead><tr><th scope="col">GPU</th><th scope="col" class="num">Count</th><th scope="col" class="num">Hours</th><th scope="col" class="num">GPU-hours</th>
<th scope="col">Cheapest price</th><th scope="col" class="num">Cost at cheapest</th><th scope="col" class="num">Median $/GPU-hour</th><th scope="col" class="num">Cost at median</th></tr></thead>
<tbody>${(e.options || []).map((o) => html`<tr><th scope="row">${o.gpu_name}<span class="sub">${fmtNum(o.vram_gb, 0)} GB</span></th><td class="num">${o.n_gpus}</td>
<td class="num">${o.hours ? hours(o.hours) : html`<span title="${o.not_estimated || ""}">not estimated</span>`}</td><td class="num">${fmtPair(o.gpu_hours, (x) => fmtNum(x, 1))}</td>
<td>${priceCell(o.cheapest)}</td><td class="num">${money(o.cost_cheapest)}</td><td class="num">${fmtRate(o.median_usd_per_gpu_hour)}</td><td class="num">${money(o.cost_median)}</td></tr>`)}</tbody>
</table></div>
${(e.not_estimated || []).length ? html`<h3>GPUs not estimated</h3><ul>${e.not_estimated.map((x) => html`<li><strong>${x.gpu_name || x.gpu}</strong>: ${x.reason}</li>`)}</ul>` : ""}
</section>
<section aria-labelledby="${idPrefix}-managed"><h2 id="${idPrefix}-managed">Managed fine-tuning</h2>
${managed.length ? html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-managed-cap"><table class="data">
<caption id="${idPrefix}-managed-cap">Managed offerings that can fine-tune a model of this size with this method</caption>
<thead><tr><th scope="col">Provider</th><th scope="col">Offering</th><th scope="col">Size band</th><th scope="col">Kind</th><th scope="col" class="num">Estimated cost</th><th scope="col">Basis</th><th scope="col" class="num">Minimum</th><th scope="col">Status</th></tr></thead>
<tbody>${managed.map((o) => html`<tr class="${o.available === false ? "unavailable" : ""}"><th scope="row">${o.provider}${sameManaged(o) ? html` ${badge("cheapest", "success")}` : ""}</th>
<td>${o.offering}${o.model ? html`<span class="sub">${o.model}</span>` : ""}${o.source ? html`<span class="sub">${extLink(o.source, "source")}</span>` : ""}</td><td>${o.band || DASH}</td><td>${o.kind}</td>
<td class="num">${money(o.cost)}</td><td class="wrap notes">${o.basis || DASH}</td><td class="num">${typeof o.minimum_charge_usd === "number" ? fmtMoney(o.minimum_charge_usd) : DASH}</td>
<td>${statusBadge(o.status)}</td></tr>`)}</tbody></table></div>
<p class="meta">GPU-time products are priced with this estimate's GPU-hours, so they are listed but not compared with per-token offerings.</p>`
    : html`<p>No managed offering in the catalogue covers this model size and method.</p>`}
</section>
<section aria-labelledby="${idPrefix}-serving"><h2 id="${idPrefix}-serving">Serving cost against frontier APIs</h2>
${serving ? html`<p>Serving the fine-tuned model on ${serving.n_gpus}× ${serving.gpu_name} (${fmtGb(serving.need_gb)} needed) at ${fmtRate(serving.usd_per_hour)}/hour
${serving.price ? html`(${serving.price.provider})` : ""}: about ${fmtPair(serving.throughput_rps, (x) => fmtNum(x, 0))} requests per second, so
<strong>${money(serving.cost_per_1m_requests)}</strong> per million requests when the GPU is busy.</p>
${serving.mfu_is_training_proxy ? html`<p class="meta">No inference MFU data: the training MFU range is used as a stand-in, which is conservative for batched prefill.</p>` : ""}
${frontier.length ? html`${barChart({ id: `${idPrefix}-serving-chart`, title: "Cost per million requests: your model against frontier APIs",
    desc: `USD per one million classification requests (${fmtNum(serving.api_output_tokens, 0)} output tokens each for the APIs); the first bar is the fine-tuned model on its own GPU at full use.`,
    data: [{ label: "Fine-tuned (self-hosted)", value: serving.cost_per_1m_requests?.[1], display: money(serving.cost_per_1m_requests), series: "a" },
      ...frontier.slice(0, 12).map((f) => ({ label: f.model, value: f.api_cost_per_1m_requests, display: fmtMoney(f.api_cost_per_1m_requests), series: "b" }))],
    series: [{ key: "a", label: "self-hosted" }, { key: "b", label: "frontier API" }], unit: "USD", labelWidth: 190 })}
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-be-cap"><table class="data compact">
<caption id="${idPrefix}-be-cap">Break-even: above this many requests per minute, the self-hosted model is cheaper than the API</caption>
<thead><tr><th scope="col">Frontier model</th><th scope="col" class="num">API $ per 1M requests</th><th scope="col" class="num">Break-even requests/minute</th></tr></thead>
<tbody>${frontier.map((f) => html`<tr><th scope="row">${f.model}</th><td class="num">${fmtMoney(f.api_cost_per_1m_requests)}</td>
<td class="num">${typeof f.break_even_rpm === "number" ? fmtNum(f.break_even_rpm, f.break_even_rpm < 10 ? 1 : 0) : DASH}</td></tr>`)}</tbody></table></div>` : ""}`
    : html`<p>No serving estimate (no GPU with specs and a price holds this model).</p>`}
</section>
<section aria-labelledby="${idPrefix}-assume"><h2 id="${idPrefix}-assume">Assumptions</h2>
${e.mfu ? html`<p>MFU (model FLOPs utilisation) ${fmtPct(e.mfu.low, 0)}–${fmtPct(e.mfu.high, 0)}: ${e.mfu.setting}${e.mfu.derived ? " (derived)" : ""}.
${e.mfu.source ? html`Source: ${String(e.mfu.source).split(/;\s*/).map((s, i) => html`${i ? ", " : ""}${extLink(s)}`)}` : ""}</p>` : ""}
<ul>${(e.assumptions || []).map((a) => html`<li>${a}</li>`)}</ul>
<p class="meta">Every figure is an estimate. Time a short run and pass its tokens per second (advanced options) to calibrate.</p>
</section>
</div>`;
}

function opt(value, label, current) {
  return html`<option value="${value}"${String(value) === String(current ?? "") ? raw(" selected") : ""}>${label}</option>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const p = costParams(q);
    const kinds = state.engine && state.catalog && state.engine.listPricingKinds ? safeKinds(state) : pricingKinds(b);
    const ready = Boolean(p.model && p.examples && p.avgTokens);
    const engineMsg = engineNotice(state);
    let results = "";
    if (ready && !engineMsg) {
      const r = runEstimate(state, p);
      results = r.error ? notice(r.userError ? "warning" : "error", html`<p>${r.error.message || String(r.error)}</p>`,
        { title: r.userError ? "Check the inputs" : "The estimator failed" }) : estimateView(r.estimate);
    }
    return String(html`${pageHeader({ title: "Training cost", intro: "Estimate GPU memory, training time and cost for fine-tuning a model on your data, compare managed offerings and see when serving it beats a frontier API." })}
<form id="cost-form" class="form-grid" novalidate aria-describedby="cost-help">
<p id="cost-help" class="meta span-all">Pick a catalogue model or type a Hugging Face id or a size such as 7B, 500M or 30B-A3B. Tokens are per example (prompt and text).</p>
<div class="field span-2"><label for="cost-model">Model</label><input id="cost-model" name="model" list="cost-models" value="${p.model}" required autocomplete="off" placeholder="qwen3.5-4b, Qwen/Qwen3.5-4B or 7B">
<datalist id="cost-models">${b.models.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</datalist></div>
<div class="field"><label for="cost-examples">Examples</label><input id="cost-examples" name="examples" type="number" min="1" step="1" required value="${p.examples ?? 10000}"></div>
<div class="field"><label for="cost-tokens">Average tokens per example</label><input id="cost-tokens" name="tokens" type="number" min="1" step="1" required value="${p.avgTokens ?? 300}"></div>
<div class="field"><label for="cost-epochs">Epochs</label><input id="cost-epochs" name="epochs" type="number" min="0.1" step="0.1" value="${p.epochs}"></div>
<div class="field"><label for="cost-method">Method</label><select id="cost-method" name="method">${METHODS.map(([v, l]) => opt(v, l, p.method))}</select></div>
<div class="field"><label for="cost-gpu">GPU (optional)</label><select id="cost-gpu" name="gpu">${opt("", "Compare all GPUs", p.gpu)}${b.gpus.map((g) => opt(g.id, g.name, p.gpu))}</select></div>
<div class="field"><label for="cost-pricing">Pricing</label><select id="cost-pricing" name="pricing">${kinds.map((k) => opt(k, k, p.pricing))}</select></div>
<div class="field"><span class="label-like">Memory</span><label class="check"><input id="cost-gc" name="gc" type="checkbox" value="1"${p.gradCheckpointing ? raw(" checked") : ""}> Gradient checkpointing</label></div>
<details class="span-all advanced"${p.mfu || p.tokensPerSecond || p.qloraSlowdown || p.serveGpu || q.out ? raw(" open") : ""}><summary>Advanced options</summary><div class="form-grid">
<div class="field"><label for="cost-tps">Measured tokens per second</label><input id="cost-tps" name="tps" type="number" min="0" step="any" value="${p.tokensPerSecond ?? ""}"></div>
<div class="field"><label for="cost-mfu">MFU range (e.g. 0.3-0.5)</label><input id="cost-mfu" name="mfu" value="${q.mfu || ""}" pattern="[0-9.]+(-[0-9.]+)?"></div>
<div class="field"><label for="cost-qs">QLoRA slowdown (×)</label><input id="cost-qs" name="qs" type="number" min="1" step="0.01" value="${p.qloraSlowdown ?? ""}"></div>
<div class="field"><label for="cost-out">API output tokens per request</label><input id="cost-out" name="out" type="number" min="0" step="1" value="${p.apiOutputTokens}"></div>
<div class="field"><label for="cost-serve">Serving GPU</label><select id="cost-serve" name="serve">${opt("", "Smallest that fits", p.serveGpu)}${b.gpus.map((g) => opt(g.id, g.name, p.serveGpu))}</select></div>
</div></details>
<div class="actions span-all"><button type="submit" class="btn primary">Estimate</button>
${ready ? html`<a class="btn" href="${href("/onboard", { model: p.model, method: p.method })}">Use for a new project</a>` : ""}</div>
</form>
${engineMsg || engineVersionNote(state)}
<div id="cost-results" class="print-results" aria-live="polite">${results}</div>`);
  });
}

function safeKinds(state) {
  try {
    const k = state.engine.listPricingKinds(state.catalog);
    return Array.isArray(k) && k.length ? k : pricingKinds(state.bundle);
  } catch {
    return pricingKinds(state.bundle);
  }
}

export function mount(root, state) {
  const form = root.querySelector("#cost-form");
  if (!form) return null;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const model = String(d.get("model") || "").trim();
    if (!model) {
      form.querySelector("#cost-model").focus();
      state.app.announce("Enter a model or a size such as 7B");
      return;
    }
    state.app.setQuery({ model, examples: d.get("examples") || null, tokens: d.get("tokens") || null, epochs: d.get("epochs") || null,
      method: d.get("method") || null, gpu: d.get("gpu") || null, pricing: d.get("pricing") === "on-demand" ? null : d.get("pricing"),
      gc: d.get("gc") ? "1" : null, tps: d.get("tps") || null, mfu: d.get("mfu") || null, qs: d.get("qs") || null,
      out: d.get("out") && d.get("out") !== "5" ? d.get("out") : null, serve: d.get("serve") || null }, { replace: false });
    state.app.announce("Estimate updated");
  });
  return null;
}
