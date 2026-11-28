// Sortable, paginated tables. Sort and page live in the hash query (keys can be prefixed when a
// page has more than one table), so a sorted, filtered view can be shared as a link.

import { html, raw } from "./html.js";
import { numParam } from "../router.js";

export const PAGE_SIZES = [25, 50, 100, 200];

function cmp(a, b) {
  const an = a === null || a === undefined || a === "" || (typeof a === "number" && Number.isNaN(a));
  const bn = b === null || b === undefined || b === "" || (typeof b === "number" && Number.isNaN(b));
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
}

// Missing values always sort last, in both directions.
export function sortRows(rows, columns, key, dir = "asc") {
  const col = columns.find((c) => c.key === key);
  if (!col) return rows;
  const get = col.sortValue || ((r) => r[key]);
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const va = get(a);
    const vb = get(b);
    const missingA = va === null || va === undefined || va === "";
    const missingB = vb === null || vb === undefined || vb === "";
    if (missingA || missingB) return cmp(va, vb);
    return sign * cmp(va, vb);
  });
}

export function paginate(rows, page = 1, size = 50) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, page), pages);
  const start = (p - 1) * size;
  return { items: rows.slice(start, start + size), page: p, pages, total, start: total ? start + 1 : 0, end: Math.min(total, start + size), size };
}

// Reads sort, dir, page and size (with an optional key prefix) from the query.
export function tableState(query, { prefix = "", sort = null, dir = "asc", size = 50 } = {}) {
  const s = query?.[`${prefix}sort`] || sort;
  const d = query?.[`${prefix}dir`] === "desc" ? "desc" : query?.[`${prefix}dir`] === "asc" ? "asc" : dir;
  return { sort: s, dir: d, page: numParam(query, `${prefix}page`, 1, { min: 1, integer: true }),
    size: PAGE_SIZES.includes(numParam(query, `${prefix}size`, size)) ? numParam(query, `${prefix}size`, size) : size, prefix };
}

// columns: [{key, label, numeric, sortable, render(row), sortValue(row), title, className}]
export function renderTable({ id, caption, columns, rows, state = {}, rowHeader = null, empty = "No rows match.", rowClass = null,
  captionClass = "" }) {
  const prefix = state.prefix || "";
  const head = columns.map((c) => {
    const sortable = c.sortable !== false;
    const active = state.sort === c.key;
    const ariaSort = active ? (state.dir === "desc" ? "descending" : "ascending") : "none";
    const cls = [c.numeric ? "num" : "", c.className || ""].filter(Boolean).join(" ");
    if (!sortable) return html`<th scope="col"${raw(cls ? ` class="${cls}"` : "")}${c.title ? html` title="${c.title}"` : ""}>${c.label}</th>`;
    const next = active && state.dir === "asc" ? "desc" : "asc";
    return html`<th scope="col" aria-sort="${ariaSort}"${raw(cls ? ` class="${cls}"` : "")}${c.title ? html` title="${c.title}"` : ""}><button type="button" class="sort" data-sort-key="${c.key}" data-sort-dir="${active ? next : c.defaultDir || "asc"}" data-sort-prefix="${prefix}">${c.label}<span class="sort-icon" aria-hidden="true">${active ? (state.dir === "desc" ? "▼" : "▲") : "↕"}</span></button></th>`;
  });
  const body = rows.length ? rows.map((r) => html`<tr${rowClass ? html` class="${rowClass(r) || ""}"` : ""}>${columns.map((c) => {
    const v = c.render ? c.render(r) : r[c.key];
    const cls = [c.numeric ? "num" : "", c.className || ""].filter(Boolean).join(" ");
    if (rowHeader === c.key) return html`<th scope="row"${raw(cls ? ` class="${cls}"` : "")}>${v}</th>`;
    return html`<td${raw(cls ? ` class="${cls}"` : "")}>${v}</td>`;
  })}</tr>`) : html`<tr><td colspan="${columns.length}" class="empty">${empty}</td></tr>`;
  return html`<div class="table-wrap" role="region" aria-labelledby="${id}-caption" tabindex="0">
<table class="data" id="${id}"><caption id="${id}-caption"${raw(captionClass ? ` class="${captionClass}"` : "")}>${caption}</caption>
<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function renderPager({ id, page, pages, total, start, end, size, prefix = "", noun = "rows" }) {
  if (total === 0) return html`<p class="pager-info" id="${id}">No ${noun}.</p>`;
  return html`<nav class="pager" aria-label="${noun} pages" id="${id}">
<span class="pager-info">${start.toLocaleString("en-US")}–${end.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${noun}</span>
<button type="button" class="btn small" data-page="${page - 1}" data-page-prefix="${prefix}"${page <= 1 ? raw(" disabled") : ""}>Previous</button>
<span class="pager-pos">Page ${page} of ${pages}</span>
<button type="button" class="btn small" data-page="${page + 1}" data-page-prefix="${prefix}"${page >= pages ? raw(" disabled") : ""}>Next</button>
<label class="inline">Per page <select data-page-size data-page-prefix="${prefix}" id="${id}-size">${PAGE_SIZES.map((s) => html`<option value="${s}"${s === size ? raw(" selected") : ""}>${s}</option>`)}</select></label>
</nav>`;
}

// Wires sort buttons, pager buttons and page-size selects inside root to app.setQuery.
export function wireTables(root, app) {
  root.addEventListener("click", (e) => {
    const sortBtn = e.target.closest?.("[data-sort-key]");
    if (sortBtn && root.contains(sortBtn)) {
      const p = sortBtn.dataset.sortPrefix || "";
      app.setQuery({ [`${p}sort`]: sortBtn.dataset.sortKey, [`${p}dir`]: sortBtn.dataset.sortDir, [`${p}page`]: null });
      return;
    }
    const pageBtn = e.target.closest?.("[data-page]");
    if (pageBtn && root.contains(pageBtn) && !pageBtn.disabled) {
      const p = pageBtn.dataset.pagePrefix || "";
      app.setQuery({ [`${p}page`]: Number(pageBtn.dataset.page) > 1 ? pageBtn.dataset.page : null });
    }
  });
  root.addEventListener("change", (e) => {
    const sel = e.target.closest?.("[data-page-size]");
    if (sel && root.contains(sel)) {
      const p = sel.dataset.pagePrefix || "";
      app.setQuery({ [`${p}size`]: sel.value, [`${p}page`]: null });
    }
  });
}
