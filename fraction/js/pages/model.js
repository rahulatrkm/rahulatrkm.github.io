// #/models/<id> : every field of one model, benchmark bars, licence, fine-tuning caveats and sources.

import { html, extLink, safeUrl } from "../lib/html.js";
import { fmtParams, fmtContext, fmtNum, fmtInt, DASH, humanize } from "../lib/format.js";
import { findModel, tierOf, TIER_LABELS, benchmarkLabel, isPercentBenchmark, licenceRestriction } from "../lib/catalog.js";
import { barChart } from "../lib/charts.js";
import { pageHeader, href, badge, needsBundle, notice, kv, linkList } from "./common.js";

const KNOWN = new Set(["id", "hf_id", "name", "family", "developer", "released", "arch", "params_total_b", "params_active_b", "context_k", "modalities",
  "license", "license_url", "commercial_use", "gated", "multilingual", "reasoning", "variant", "benchmarks", "benchmark_notes", "notes", "sources",
  "status", "finetune_caveat", "finetune_notes", "params_approx"]);

export function title(state) {
  const m = state.bundle ? findModel(state.bundle, state.route?.params?.id) : null;
  return m ? m.name || m.id : "Model";
}

function value(v) {
  if (v === null || v === undefined || v === "") return DASH;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") : DASH;
  if (typeof v === "object") return JSON.stringify(v);
  if (typeof v === "string" && safeUrl(v)) return extLink(v);
  return String(v);
}

export function render(state) {
  return needsBundle(state, () => {
    const id = state.route.params.id;
    const m = findModel(state.bundle, id);
    if (!m) {
      return String(html`${pageHeader({ title: "Model not found" })}${notice("error", html`<p>No model with the id or Hugging Face id <code>${id}</code> is in
this catalogue.</p><p><a href="${href("/models", { q: id })}">Search the models</a></p>`)}`);
    }
    const tier = tierOf(m.params_total_b);
    const bench = Object.entries(m.benchmarks || {});
    const pct = bench.filter(([k]) => isPercentBenchmark(k));
    const other = bench.filter(([k]) => !isPercentBenchmark(k));
    const restriction = licenceRestriction(m);
    const hfUrl = m.hf_id ? `https://huggingface.co/${m.hf_id.split("/").map(encodeURIComponent).join("/")}` : null;
    const extra = Object.entries(m).filter(([k]) => !KNOWN.has(k));
    return String(html`${pageHeader({
      title: m.name || m.id,
      eyebrow: [m.developer, m.family].filter(Boolean).join(" · "),
      intro: m.notes || null,
      actions: html`<a class="btn primary" href="${href("/cost", { model: m.id })}">Estimate training cost</a>
<a class="btn" href="${href("/onboard", { model: m.id })}">Use for a new project</a>
${hfUrl ? extLink(hfUrl, "Open on Hugging Face") : ""}`,
    })}
<p class="badges">${tier ? badge(TIER_LABELS[tier], "info") : ""} ${badge(m.commercial_use === "yes" ? "Commercial use allowed" : m.commercial_use === "no"
      ? "Non-commercial licence" : m.commercial_use === "restricted" ? "Commercial use restricted" : "Commercial use not recorded",
    m.commercial_use === "yes" ? "success" : m.commercial_use === "no" ? "danger" : "warning")} ${m.gated ? badge("Gated on Hugging Face", "warning") : ""}
${m.arch === "moe" ? badge("Mixture of experts", "neutral") : ""} ${m.status ? badge(humanize(m.status), "danger") : ""}</p>
<div class="grid-2">
<section aria-labelledby="md-facts"><h2 id="md-facts">Facts</h2>
${kv([
      ["Catalogue id", html`<code>${m.id}</code>`],
      ["Hugging Face id", m.hf_id ? html`<code>${m.hf_id}</code>` : DASH],
      ["Developer", m.developer], ["Family", m.family], ["Released", m.released],
      ["Architecture", m.arch === "moe" ? "mixture of experts (MoE)" : m.arch],
      ["Total parameters", html`${fmtParams(m.params_total_b, m.params_approx)}${m.params_approx ? html` <span class="meta">(approximate: not read from the repository's safetensors metadata)</span>` : ""}`],
      ["Active parameters", fmtParams(m.params_active_b, m.params_approx)],
      ["Size tier", tier ? TIER_LABELS[tier] : DASH],
      ["Context window", html`${fmtContext(m.context_k)}${typeof m.context_k === "number" ? html` <span class="meta">(${fmtInt(m.context_k >= 1000 && m.context_k % 1000 === 0 ? m.context_k * 1000 : m.context_k * 1024)} tokens)</span>` : ""}`],
      ["Inputs", (m.modalities || []).join(", ") || DASH],
      ["Multilingual", m.multilingual === true ? "yes" : m.multilingual === false ? "no" : "not recorded"],
      ["Reasoning", m.reasoning], ["Variant", m.variant], ["Status", m.status || "listed"],
      ...extra.map(([k, v]) => [humanize(k), value(v)]),
    ])}
</section>
<section aria-labelledby="md-licence"><h2 id="md-licence">Licence and restrictions</h2>
${kv([["Licence", m.license || "unknown"], ["Licence text", m.license_url ? extLink(m.license_url) : DASH],
      ["Commercial use", m.commercial_use || "not recorded"], ["Gated", m.gated === true ? "yes: accept the licence on Hugging Face and set HF_TOKEN" : m.gated === false ? "no" : "not recorded"]])}
${restriction ? notice(m.commercial_use === "no" ? "error" : "warning", html`<p>${restriction}</p>`, { title: m.commercial_use === "no" ? "Not for commercial use" : "Restriction" }) : ""}
<h2>Fine-tuning</h2>
${m.finetune_caveat ? notice("warning", html`<p>${m.finetune_caveat}</p>`, { title: "Fine-tuning caveat" }) : html`<p>No known fine-tuning caveat.</p>`}
${m.finetune_notes ? html`<p>${m.finetune_notes}</p>` : ""}
</section>
</div>
<section aria-labelledby="md-bench"><h2 id="md-bench">Benchmarks</h2>
${bench.length ? html`${pct.length ? barChart({ id: "md-bench-chart", title: `Published benchmark scores of ${m.name || m.id}`,
      desc: "Scores from 0 to 100 as published; see the notes below for settings and who measured them.", max: 100,
      data: pct.map(([k, v]) => ({ label: benchmarkLabel(state.bundle, k), value: v, display: fmtNum(v, 1) })) }) : ""}
${other.length ? kv(other.map(([k, v]) => [benchmarkLabel(state.bundle, k), fmtInt(v)])) : ""}
${m.benchmark_notes ? html`<p><strong>Notes:</strong> ${m.benchmark_notes}</p>` : ""}` : html`<p>No published benchmark scores in the catalogue.</p>`}
</section>
<section aria-labelledby="md-sources"><h2 id="md-sources">Sources</h2>${linkList(m.sources)}</section>`);
  });
}

// Links only: nothing to wire.
export function mount() {
  return null;
}
