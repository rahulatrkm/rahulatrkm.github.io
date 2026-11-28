// #/models : searchable, filterable, sortable table of the open-weight models.

import { html, raw } from "../lib/html.js";
import { fmtParams, fmtContext, fmtNum, fmtInt, DASH } from "../lib/format.js";
import { TIERS, TIER_LABELS, tierOf, filterModels, distinct, benchmarkKeys, benchmarkLabel, isPercentBenchmark } from "../lib/catalog.js";
import { listParam, numParam, boolParam } from "../router.js";
import { renderTable, renderPager, sortRows, paginate, tableState, wireTables } from "../lib/table.js";
import { pageHeader, href, badge, needsBundle } from "./common.js";

export const title = "Models";

const CONTEXTS = [[8, "8K"], [32, "32K"], [128, "128K"], [256, "256K"], [1000, "1M"]];

export function filtersFrom(query) {
  return {
    q: query.q || "",
    tier: listParam(query, "tier").filter((t) => TIERS.includes(t)),
    commercial: ["yes", "no", "restricted"].includes(query.commercial) ? query.commercial : "",
    license: query.license || "",
    developer: query.dev || "",
    family: query.family || "",
    multilingual: ["yes", "no", "unknown"].includes(query.ml) ? query.ml : "",
    reasoning: ["none", "thinking", "hybrid"].includes(query.reasoning) ? query.reasoning : "",
    modality: query.modality || "",
    minContext: numParam(query, "ctx", null, { min: 1 }),
    status: ["available", "unavailable"].includes(query.status) ? query.status : "",
  };
}

function select(id, name, label, value, options, anyLabel = "Any") {
  return html`<div class="field"><label for="${id}">${label}</label>
<select id="${id}" name="${name}" data-filter="${name}"><option value="">${anyLabel}</option>
${options.map(([v, l]) => html`<option value="${v}"${String(v) === String(value ?? "") ? raw(" selected") : ""}>${l}</option>`)}</select></div>`;
}

export function columns(bundle, showNotes) {
  const keys = benchmarkKeys(bundle, "models");
  const cols = [
    { key: "name", label: "Model", sortValue: (m) => m.name || m.id,
      render: (m) => html`<a href="${href(["models", m.id])}">${m.name || m.id}</a><span class="sub">${m.hf_id || m.id}</span>` },
    { key: "developer", label: "Developer", render: (m) => html`${m.developer || DASH}<span class="sub">${m.family || ""}</span>` },
    { key: "params", label: "Params", numeric: true, sortValue: (m) => m.params_total_b,
      title: "Total parameters; ~ marks counts not read from the repository's safetensors metadata",
      render: (m) => html`${fmtParams(m.params_total_b, m.params_approx)}${m.arch === "moe" && m.params_active_b && m.params_active_b !== m.params_total_b
        ? html`<span class="sub">${fmtParams(m.params_active_b, m.params_approx)} active</span>` : ""}` },
    { key: "tier", label: "Tier", sortValue: (m) => m.params_total_b, render: (m) => tierOf(m.params_total_b) || DASH },
    { key: "context", label: "Context", numeric: true, sortValue: (m) => m.context_k, render: (m) => fmtContext(m.context_k),
      title: "K = 1,024 tokens; 1M is the vendor's rounded figure" },
    { key: "license", label: "Licence", sortValue: (m) => `${m.commercial_use || "z"} ${m.license || ""}`,
      render: (m) => html`<span class="licence">${m.license || "unknown"}</span>${badge(m.commercial_use === "yes" ? "commercial" : m.commercial_use === "no"
        ? "non-commercial" : m.commercial_use === "restricted" ? "restricted" : "unknown", m.commercial_use === "yes" ? "success" : m.commercial_use === "no"
        ? "danger" : "warning")}` },
    { key: "released", label: "Released", sortValue: (m) => m.released },
    { key: "multilingual", label: "Multilingual", sortValue: (m) => (m.multilingual === true ? 1 : m.multilingual === false ? 0 : null),
      render: (m) => (m.multilingual === true ? "yes" : m.multilingual === false ? "no" : DASH) },
    { key: "reasoning", label: "Reasoning", render: (m) => m.reasoning || DASH },
    { key: "modalities", label: "Inputs", sortable: false, render: (m) => (m.modalities || []).join(", ") || DASH },
    ...keys.map((k) => ({
      key: `b:${k}`, label: benchmarkLabel(bundle, k), numeric: true, sortValue: (m) => m.benchmarks?.[k] ?? null, defaultDir: "desc",
      render: (m) => {
        const v = m.benchmarks?.[k];
        if (typeof v !== "number") return DASH;
        const shown = isPercentBenchmark(k) ? fmtNum(v, 1) : fmtInt(v);
        return m.benchmark_notes ? html`<span class="has-note" title="${m.benchmark_notes}">${shown}<span aria-hidden="true">†</span></span>` : shown;
      },
    })),
  ];
  if (showNotes) cols.push({ key: "benchmark_notes", label: "Benchmark notes", sortable: false, className: "wrap notes",
    render: (m) => m.benchmark_notes || DASH });
  return cols;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const f = filtersFrom(q);
    const showNotes = boolParam(q, "notes");
    const cols = columns(b, showNotes);
    const ts = tableState(q, { size: 50 });
    const filtered = filterModels(b.models, f);
    const sorted = ts.sort ? sortRows(filtered, cols, ts.sort, ts.dir) : filtered;
    const pg = paginate(sorted, ts.page, ts.size);
    const active = Object.entries(f).some(([, v]) => (Array.isArray(v) ? v.length : v));
    return String(html`${pageHeader({ title: "Models", intro: `${fmtInt(b.models.length)} open-weight models you can fine-tune, with licences, sizes and published benchmark scores. Select a model for every detail and its sources.` })}
<form class="filters" id="models-filters" role="search" aria-label="Filter models">
<div class="field grow"><label for="models-q">Search</label>
<input id="models-q" name="q" type="search" value="${f.q}" placeholder="Name, family, developer or Hugging Face id" autocomplete="off" data-filter="q"></div>
<fieldset class="field checks"><legend>Size tier</legend>${TIERS.map((t) => html`<label class="check"><input type="checkbox" name="tier" value="${t}" data-filter="tier"${f.tier.includes(t) ? raw(" checked") : ""}> ${TIER_LABELS[t]}</label>`)}</fieldset>
${select("models-commercial", "commercial", "Commercial use", f.commercial, [["yes", "Allowed"], ["restricted", "Restricted"], ["no", "Not allowed"]])}
${select("models-license", "license", "Licence", f.license, distinct(b.models, (m) => m.license).map((x) => [x, x]))}
${select("models-dev", "dev", "Developer", f.developer, distinct(b.models, (m) => m.developer).map((x) => [x, x]))}
${select("models-family", "family", "Family", f.family, distinct(b.models, (m) => m.family).map((x) => [x, x]))}
${select("models-ml", "ml", "Multilingual", f.multilingual, [["yes", "Yes"], ["no", "No"], ["unknown", "Not recorded"]])}
${select("models-reasoning", "reasoning", "Reasoning", f.reasoning, [["none", "None"], ["hybrid", "Hybrid (can think)"], ["thinking", "Thinking only"]])}
${select("models-modality", "modality", "Accepts input", f.modality, distinct(b.models, (m) => m.modalities).map((x) => [x, x]))}
${select("models-ctx", "ctx", "Context at least", f.minContext, CONTEXTS.map(([v, l]) => [v, l]))}
${select("models-status", "status", "Status", f.status, [["available", "Available"], ["unavailable", "Unavailable on Hugging Face"]])}
<div class="field"><span class="label-like">Columns</span><label class="check"><input type="checkbox" id="models-notes" data-filter="notes"${showNotes ? raw(" checked") : ""}> Show benchmark notes</label></div>
${active ? html`<p class="field"><a href="${href("/models", showNotes ? { notes: 1 } : null)}">Clear filters</a></p>` : ""}
</form>
<p class="meta" id="models-count" role="status">${fmtInt(filtered.length)} of ${fmtInt(b.models.length)} models match. † vendor-reported benchmark notes: hover the score
or turn on "Show benchmark notes". ~ marks an approximate parameter count.</p>
${renderTable({ id: "models-table", caption: "Open-weight models", columns: cols, rows: pg.items, state: ts, rowHeader: "name",
      empty: "No model matches these filters." })}
${renderPager({ id: "models-pager", ...pg, noun: "models" })}`);
  });
}

export function mount(root, state) {
  const app = state.app;
  const form = root.querySelector("#models-filters");
  if (!form) return null;
  form.addEventListener("submit", (e) => e.preventDefault());
  let timer = null;
  form.addEventListener("input", (e) => {
    if (e.target.dataset.filter !== "q") return;
    clearTimeout(timer);
    timer = setTimeout(() => app.setQuery({ q: e.target.value.trim() || null, page: null }), 250);
  });
  form.addEventListener("change", (e) => {
    const name = e.target.dataset.filter;
    if (!name || name === "q") return;
    if (name === "tier") {
      const tiers = [...form.querySelectorAll('input[name="tier"]:checked')].map((x) => x.value);
      app.setQuery({ tier: tiers.length ? tiers.join(",") : null, page: null });
    } else if (name === "notes") app.setQuery({ notes: e.target.checked ? "1" : null });
    else app.setQuery({ [name]: e.target.value || null, page: null });
  });
  wireTables(root, app);
  return () => clearTimeout(timer);
}
