// #/recommend : rank catalogue models for a classification fine-tune (the engine's recommend,
// a port of `fraction-ml recommend`).

import { html, raw } from "../lib/html.js";
import { fmtParams, fmtGb, fmtMs, fmtNum, fmtInt, DASH } from "../lib/format.js";
import { numParam, boolParam } from "../router.js";
import { findModel, TIER_LABELS } from "../lib/catalog.js";
import { scoreBar } from "../lib/charts.js";
import { pageHeader, href, needsBundle, engineNotice, engineVersionNote, notice, badge } from "./common.js";

export const title = "Pick a model";

export function recommendParams(query) {
  return {
    latencyMs: numParam(query, "latency", null, { min: 1 }),
    gpu: query.gpu || null,
    vramGb: query.gpu ? null : numParam(query, "vram", null, { min: 1 }),
    commercialOnly: boolParam(query, "commercial"),
    multilingual: boolParam(query, "multilingual"),
    examples: numParam(query, "examples", null, { min: 1, integer: true }),
    avgTokens: numParam(query, "tokens", 300, { min: 1 }),
    method: ["lora", "qlora", "full"].includes(query.method) ? query.method : null,
    includeUnavailable: boolParam(query, "unavailable"),
  };
}

export function runRecommend(state, params) {
  const key = JSON.stringify(params);
  if (state.page.recKey === key) return state.page.recResult;
  let result;
  try {
    result = { rec: state.engine.recommend(state.catalog, params) };
  } catch (e) {
    result = { error: e, userError: Boolean(state.engine.EngineError && e instanceof state.engine.EngineError) };
  }
  state.page.recKey = key;
  state.page.recResult = result;
  return result;
}

const METHOD_LABEL = { lora: "LoRA", qlora: "QLoRA", full: "full" };

// The ranked list, shared with the onboarding wizard (choose = radio buttons instead of links).
export function rankedTable(bundle, rec, { limit = 20, params = {}, choose = null, chosen = null, idPrefix = "rec" } = {}) {
  const rows = (rec.ranked || []).slice(0, limit);
  const maxScore = Math.max(1, ...rows.map((r) => r.score || 0));
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-cap"><table class="data ranked" id="${idPrefix}-table">
<caption id="${idPrefix}-cap">Recommended models for ${rec.hardware} (best first; scores blend capability with speed and size)</caption>
<thead><tr>${choose ? html`<th scope="col"><span class="visually-hidden">Choose</span></th>` : ""}<th scope="col" class="num">#</th><th scope="col">Model</th><th scope="col">Score</th><th scope="col">Method</th>
<th scope="col" class="num">Params</th><th scope="col" class="num">Memory</th><th scope="col" class="num">Est. latency</th><th scope="col">Licence</th><th scope="col">Why</th>${choose ? "" : html`<th scope="col">Next</th>`}</tr></thead>
<tbody>${rows.map((r, i) => {
    const m = findModel(bundle, r.id) || {};
    const key = r.hf_id || r.id;
    const isChosen = chosen && (chosen === r.id || chosen === r.hf_id);
    return html`<tr${isChosen ? raw(' class="chosen"') : ""}>
${choose ? html`<td><input type="radio" name="${choose}" id="${idPrefix}-pick-${i}" value="${r.id}" data-method="${r.method}"${isChosen ? raw(" checked") : ""}><label class="visually-hidden" for="${idPrefix}-pick-${i}">Choose ${r.name || r.id}</label></td>` : ""}
<td class="num">${i + 1}</td>
<th scope="row"><a href="${href(["models", r.id])}">${r.name || r.id}</a><span class="sub">${key}</span>${r.tier ? html`<span class="sub">${TIER_LABELS[r.tier] || r.tier}</span>` : ""}</th>
<td>${scoreBar(r.score, maxScore, "score")} <span class="score">${fmtNum(r.score, 2)}</span></td>
<td>${METHOD_LABEL[r.method] || r.method}</td>
<td class="num">${fmtParams(r.params_total_b, m.params_approx)}${r.params_active_b && r.params_active_b !== r.params_total_b ? html`<span class="sub">${fmtParams(r.params_active_b)} active</span>` : ""}</td>
<td class="num">${fmtGb(r.vram_need_gb)}</td>
<td class="num">${typeof r.est_latency_ms === "number" ? html`<span title="${r.latency_basis}">${fmtMs(r.est_latency_ms)}</span>` : DASH}</td>
<td>${r.license || "unknown"} ${r.commercial_use && r.commercial_use !== "yes" ? badge(r.commercial_use === "no" ? "non-commercial" : "restricted", r.commercial_use === "no" ? "danger" : "warning") : ""}</td>
<td class="wrap"><ul class="reasons">${(r.reasons || []).map((x) => html`<li>${x}</li>`)}</ul></td>
${choose ? "" : html`<td class="actions-cell"><a href="${href("/cost", { model: r.id, method: r.method, examples: params.examples, tokens: params.avgTokens, gpu: params.gpu })}">Estimate cost</a>
<a href="${href("/onboard", { model: r.id, method: r.method })}">Onboard</a></td>`}</tr>`;
  })}</tbody></table></div>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const p = recommendParams(q);
    const limit = numParam(q, "top", 20, { min: 1, max: 500, integer: true });
    const engineMsg = engineNotice(state);
    let results = "";
    if (!engineMsg) {
      const r = runRecommend(state, p);
      if (r.error) {
        results = notice(r.userError ? "warning" : "error", html`<p>${r.error.message || String(r.error)}</p>`, { title: r.userError ? "Check the inputs" : "The recommender failed" });
      } else {
        const rec = r.rec;
        results = html`<p><strong>${fmtInt(rec.ranked.length)}</strong> models fit ${rec.hardware}; ${fmtInt(rec.excluded.length)} were left out.</p>
${(rec.notes || []).length ? html`<ul class="notes-list">${rec.notes.map((n) => html`<li>${n}</li>`)}</ul>` : ""}
${rec.ranked.length ? rankedTable(b, rec, { limit, params: p }) : notice("warning", html`<p>No catalogue model passes these filters: relax the latency, memory or licence limits.</p>`)}
${rec.ranked.length > limit ? html`<p><a class="btn small" href="${href("/recommend", { ...q, top: Math.min(rec.ranked.length, limit + 20) })}">Show ${Math.min(20, rec.ranked.length - limit)} more</a></p>` : ""}
${rec.excluded.length ? html`<details class="excluded"><summary>Left out: ${fmtInt(rec.excluded.length)} models and why</summary>
<div class="table-wrap"><table class="data compact"><caption>Models left out by the filters</caption><thead><tr><th scope="col">Model</th><th scope="col">Why</th></tr></thead>
<tbody>${rec.excluded.map((x) => html`<tr><th scope="row"><a href="${href(["models", x.id])}">${findModel(b, x.id)?.name || x.id}</a></th><td>${x.why}</td></tr>`)}</tbody></table></div></details>` : ""}`;
      }
    }
    const opt = (v, l, cur) => html`<option value="${v}"${String(v) === String(cur ?? "") ? raw(" selected") : ""}>${l}</option>`;
    return String(html`${pageHeader({ title: "Pick a model", intro: "Rank the catalogue's open-weight models for a classifier you will fine-tune, by your GPU, latency budget, licence needs and data size." })}
<form id="rec-form" class="form-grid" novalidate>
<div class="field"><label for="rec-latency">Latency target per request (ms)</label><input id="rec-latency" name="latency" type="number" min="1" step="1" value="${p.latencyMs ?? ""}" placeholder="no limit"></div>
<div class="field"><label for="rec-gpu">GPU</label><select id="rec-gpu" name="gpu">${opt("", "Any, or memory below", p.gpu)}${b.gpus.map((g) => opt(g.id, `${g.name}`, p.gpu))}</select></div>
<div class="field"><label for="rec-vram">Or GPU memory (GB)</label><input id="rec-vram" name="vram" type="number" min="1" step="1" value="${p.vramGb ?? ""}" placeholder="not limited"></div>
<div class="field"><label for="rec-examples">Labelled examples</label><input id="rec-examples" name="examples" type="number" min="1" step="1" value="${p.examples ?? ""}" placeholder="unknown"></div>
<div class="field"><label for="rec-tokens">Average prompt tokens</label><input id="rec-tokens" name="tokens" type="number" min="1" step="1" value="${p.avgTokens}"></div>
<div class="field"><label for="rec-method">Method</label><select id="rec-method" name="method">${opt("", "LoRA, else QLoRA", p.method)}${opt("lora", "LoRA", p.method)}${opt("qlora", "QLoRA", p.method)}${opt("full", "Full fine-tuning", p.method)}</select></div>
<fieldset class="field checks span-2"><legend>Constraints</legend>
<label class="check"><input type="checkbox" name="commercial" value="1"${p.commercialOnly ? raw(" checked") : ""}> Commercial use only</label>
<label class="check"><input type="checkbox" name="multilingual" value="1"${p.multilingual ? raw(" checked") : ""}> Multilingual</label>
<label class="check"><input type="checkbox" name="unavailable" value="1"${p.includeUnavailable ? raw(" checked") : ""}> Include models unavailable on Hugging Face</label></fieldset>
<div class="actions span-all"><button type="submit" class="btn primary">Recommend</button></div>
</form>
${engineMsg || engineVersionNote(state)}
<div id="rec-results" class="print-results">${results}</div>`);
  });
}

export function mount(root, state) {
  const form = root.querySelector("#rec-form");
  if (!form) return null;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const d = new FormData(form);
    state.app.setQuery({ latency: d.get("latency") || null, gpu: d.get("gpu") || null, vram: d.get("gpu") ? null : d.get("vram") || null,
      examples: d.get("examples") || null, tokens: d.get("tokens") && d.get("tokens") !== "300" ? d.get("tokens") : null, method: d.get("method") || null,
      commercial: d.get("commercial") ? "1" : null, multilingual: d.get("multilingual") ? "1" : null, unavailable: d.get("unavailable") ? "1" : null,
      top: null }, { replace: false });
    state.app.announce("Recommendations updated");
  });
  return null;
}
