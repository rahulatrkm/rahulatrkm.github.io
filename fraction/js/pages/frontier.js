// #/frontier : frontier API models with prices per million tokens, context and benchmarks, side by
// side with the best open models on the same benchmarks.

import { html, raw } from "../lib/html.js";
import { fmtRate, fmtContext, fmtNum, fmtInt, fmtPct, fmtMoney, DASH } from "../lib/format.js";
import { benchmarkKeys, benchmarkLabel, isPercentBenchmark, apiCostPer1M } from "../lib/catalog.js";
import { boolParam, numParam } from "../router.js";
import { renderTable, sortRows, tableState, wireTables } from "../lib/table.js";
import { pageHeader, needsBundle, frontierVsOpenView, linkList } from "./common.js";

export const title = "Frontier models";

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const showNotes = boolParam(q, "notes");
    const inTok = numParam(q, "in", 300, { min: 1, max: 1e6 });
    const outTok = numParam(q, "out", 5, { min: 0, max: 1e5 });
    const keys = benchmarkKeys(b, "frontier");
    const cols = [
      { key: "name", label: "Model", render: (f) => html`${f.name}<span class="sub">${f.id}</span>` },
      { key: "vendor", label: "Vendor" },
      { key: "released", label: "Released", render: (f) => f.released || DASH },
      { key: "context_k", label: "Context", numeric: true, render: (f) => fmtContext(f.context_k) },
      { key: "in", label: "Input $/M", numeric: true, sortValue: (f) => f.price_usd_per_mtok?.input, render: (f) => fmtRate(f.price_usd_per_mtok?.input) },
      { key: "cached", label: "Cached input $/M", numeric: true, sortValue: (f) => f.price_usd_per_mtok?.cached_input,
        render: (f) => fmtRate(f.price_usd_per_mtok?.cached_input) },
      { key: "out", label: "Output $/M", numeric: true, sortValue: (f) => f.price_usd_per_mtok?.output, render: (f) => fmtRate(f.price_usd_per_mtok?.output) },
      { key: "batch", label: "Batch discount", numeric: true, sortValue: (f) => f.batch_discount,
        render: (f) => (typeof f.batch_discount === "number" ? fmtPct(f.batch_discount, 0) : DASH) },
      { key: "per1m", label: "$ per 1M requests", numeric: true, sortValue: (f) => apiCostPer1M(f, inTok, outTok),
        title: `${inTok} input and ${outTok} output tokens per request, list prices`, render: (f) => fmtMoney(apiCostPer1M(f, inTok, outTok)) },
      { key: "open_weights", label: "Open weights", render: (f) => (f.open_weights ? "yes" : "no") },
      ...keys.map((k) => ({ key: `b:${k}`, label: benchmarkLabel(b, k), numeric: true, defaultDir: "desc", sortValue: (f) => f.benchmarks?.[k] ?? null,
        render: (f) => (typeof f.benchmarks?.[k] === "number" ? (isPercentBenchmark(k) ? fmtNum(f.benchmarks[k], 1) : fmtInt(f.benchmarks[k])) : DASH) })),
    ];
    if (showNotes) {
      cols.push({ key: "notes", label: "Notes", sortable: false, className: "wrap notes", render: (f) => f.notes || DASH });
      cols.push({ key: "sources", label: "Sources", sortable: false, className: "wrap", render: (f) => linkList(f.sources) });
    }
    const ts = tableState(q, { sort: "per1m", dir: "asc" });
    const rows = sortRows(b.frontier, cols, ts.sort, ts.dir);
    return String(html`${pageHeader({ title: "Frontier models", intro: "List prices of the frontier APIs your fine-tuned model competes with, per million tokens, with context windows and published benchmark scores." })}
<form class="filters" id="frontier-form" aria-label="Request size for the cost column">
<div class="field"><label for="fr-in">Input tokens per request</label><input id="fr-in" type="number" min="1" step="1" value="${inTok}" data-q="in"></div>
<div class="field"><label for="fr-out">Output tokens per request</label><input id="fr-out" type="number" min="0" step="1" value="${outTok}" data-q="out"></div>
<div class="field"><span class="label-like">Columns</span><label class="check"><input type="checkbox" id="fr-notes" data-q="notes"${showNotes ? raw(" checked") : ""}> Show notes and sources</label></div>
</form>
${renderTable({ id: "frontier-table", caption: `Frontier models (USD per million tokens; $ per 1M requests assumes ${inTok} input and ${outTok} output tokens)`,
      columns: cols, rows, state: ts, rowHeader: "name" })}
<p class="meta">Batch discount: the share taken off for asynchronous batch requests. Cached input applies to repeated prompt prefixes.</p>
<section aria-labelledby="fr-vs"><h2 id="fr-vs">Frontier against the best open models</h2>
<p>The same benchmarks reported for open-weight models in the catalogue. A fine-tuned small model is judged on your task, not on these, but the gap
shows how much general capability you trade for speed and cost.</p>
${frontierVsOpenView(b, { idPrefix: "fr-fvo" })}
</section>`);
  });
}

export function mount(root, state) {
  const form = root.querySelector("#frontier-form");
  if (!form) return null;
  form.addEventListener("submit", (e) => e.preventDefault());
  form.addEventListener("change", (e) => {
    const k = e.target.dataset.q;
    if (!k) return;
    if (k === "notes") state.app.setQuery({ notes: e.target.checked ? "1" : null });
    else state.app.setQuery({ [k]: e.target.value || null });
  });
  wireTables(root, state.app);
  return null;
}
