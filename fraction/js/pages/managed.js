// #/managed : managed fine-tuning offerings; retired and closed offerings are marked clearly.

import { html, raw, extLink } from "../lib/html.js";
import { fmtRate, fmtMoney, fmtNum, fmtInt, DASH, humanize } from "../lib/format.js";
import { distinct, offeringUnavailable } from "../lib/catalog.js";
import { boolParam } from "../router.js";
import { renderTable, renderPager, sortRows, paginate, tableState, wireTables } from "../lib/table.js";
import { pageHeader, needsBundle, statusBadge } from "./common.js";

export const title = "Managed fine-tuning";

function band(o) {
  const lo = o.min_params_b;
  const hi = o.max_params_b;
  if (typeof lo === "number" && typeof hi === "number") return `${fmtNum(lo, 2)}–${fmtNum(hi, 1)}B`;
  if (typeof hi === "number") return `up to ${fmtNum(hi, 1)}B`;
  if (typeof lo === "number") return `${fmtNum(lo, 2)}B and up`;
  return o.model_size_band || DASH;
}

function sel(id, key, label, value, options) {
  return html`<div class="field"><label for="${id}">${label}</label><select id="${id}" data-q="${key}"><option value="">Any</option>
${options.map(([v, l]) => html`<option value="${v}"${v === value ? raw(" selected") : ""}>${l}</option>`)}</select></div>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const hide = boolParam(q, "hide");
    const text = String(q.q || "").toLowerCase().trim();
    let rows = b.offerings.map((o, i) => ({ ...o, _i: i }));
    if (text) rows = rows.filter((o) => [o.provider, o.offering, o.model, o.notes].filter(Boolean).join(" ").toLowerCase().includes(text));
    if (q.provider) rows = rows.filter((o) => o.provider === q.provider);
    if (q.method) rows = rows.filter((o) => o.method === q.method);
    if (q.status) rows = rows.filter((o) => o.status === q.status);
    if (hide) rows = rows.filter((o) => !offeringUnavailable(o));
    const cols = [
      { key: "provider", label: "Provider" },
      { key: "offering", label: "Offering", render: (o) => html`${o.offering || DASH}${o.model ? html`<span class="sub">${o.model}</span>` : ""}` },
      { key: "band", label: "Model size", sortValue: (o) => o.max_params_b ?? o.min_params_b, render: band },
      { key: "method", label: "Method", render: (o) => html`${o.method || DASH}${o.objective || o.adapter ? html`<span class="sub">${[o.objective, o.adapter].filter(Boolean).join(", ")}</span>` : ""}` },
      { key: "usd_per_mtok_trained", label: "$/M training tokens", numeric: true, render: (o) => fmtRate(o.usd_per_mtok_trained) },
      { key: "usd_per_gpu_hour", label: "$/GPU-hour", numeric: true, render: (o) => fmtRate(o.usd_per_gpu_hour) },
      { key: "usd_per_training_hour", label: "$/training hour", numeric: true, render: (o) => fmtRate(o.usd_per_training_hour) },
      { key: "hosting_usd_per_hour", label: "Hosting $/hour", numeric: true, render: (o) => fmtRate(o.hosting_usd_per_hour) },
      { key: "minimum_charge_usd", label: "Minimum charge", numeric: true, render: (o) => (typeof o.minimum_charge_usd === "number" ? fmtMoney(o.minimum_charge_usd) : DASH) },
      { key: "status", label: "Status", render: (o) => statusBadge(o.status) },
      { key: "source", label: "Source", sortable: false, render: (o) => (o.source ? extLink(o.source, "source") : DASH) },
      { key: "notes", label: "Notes", sortable: false, className: "wrap notes", render: (o) => o.notes || DASH },
    ];
    const ts = tableState(q, { size: 50 });
    const pg = paginate(ts.sort ? sortRows(rows, cols, ts.sort, ts.dir) : rows, ts.page, ts.size);
    const unavailable = b.offerings.filter(offeringUnavailable).length;
    return String(html`${pageHeader({ title: "Managed fine-tuning", intro: `${fmtInt(b.offerings.length)} offerings where a provider runs the training for you, priced per million training tokens or per GPU-hour.` })}
<form class="filters" id="managed-form" role="search" aria-label="Filter offerings">
<div class="field grow"><label for="managed-q">Search</label><input id="managed-q" type="search" value="${q.q || ""}" data-q="q" placeholder="Provider, offering or model" autocomplete="off"></div>
${sel("managed-provider", "provider", "Provider", q.provider || "", distinct(b.offerings, (o) => o.provider).map((x) => [x, x]))}
${sel("managed-method", "method", "Method", q.method || "", distinct(b.offerings, (o) => o.method).map((x) => [x, x]))}
${sel("managed-status", "status", "Status", q.status || "", distinct(b.offerings, (o) => o.status).map((x) => [x, humanize(x)]))}
<div class="field"><span class="label-like">Availability</span><label class="check"><input type="checkbox" data-q="hide" id="managed-hide"${hide ? raw(" checked") : ""}> Hide retired and closed offerings (${fmtInt(unavailable)})</label></div>
</form>
<p class="meta" role="status">${fmtInt(rows.length)} of ${fmtInt(b.offerings.length)} offerings. Retired offerings and those closed to new customers are listed for
reference and never counted as the cheapest option.</p>
${renderTable({ id: "managed-table", caption: "Managed fine-tuning offerings (USD)", columns: cols, rows: pg.items, state: ts, rowHeader: "provider",
      rowClass: (o) => (offeringUnavailable(o) ? "unavailable" : ""), empty: "No offering matches." })}
${renderPager({ id: "managed-pager", ...pg, noun: "offerings" })}`);
  });
}

export function mount(root, state) {
  const form = root.querySelector("#managed-form");
  if (!form) return null;
  form.addEventListener("submit", (e) => e.preventDefault());
  let timer = null;
  form.addEventListener("input", (e) => {
    if (e.target.dataset.q !== "q") return;
    clearTimeout(timer);
    timer = setTimeout(() => state.app.setQuery({ q: e.target.value.trim() || null, page: null }), 250);
  });
  form.addEventListener("change", (e) => {
    const k = e.target.dataset.q;
    if (!k || k === "q") return;
    state.app.setQuery({ [k]: k === "hide" ? (e.target.checked ? "1" : null) : e.target.value || null, page: null });
  });
  wireTables(root, state.app);
  return () => clearTimeout(timer);
}
