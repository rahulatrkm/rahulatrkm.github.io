// Small hand-written SVG charts: bar, scatter and before/after. Each chart has a title and a
// description for screen readers and a data table alternative. Colours come from CSS classes
// (no inline styles), geometry from SVG attributes.

import { html, raw } from "./html.js";

const f1 = (x) => (Math.round(x * 10) / 10).toString();

function clip(s, n) {
  const t = String(s ?? "");
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function niceTicks(min, max, count = 5) {
  if (!(max > min)) max = min + 1;
  const raw0 = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw0));
  const norm = raw0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  if (ticks[ticks.length - 1] < max) ticks.push(Number((ticks[ticks.length - 1] + step).toPrecision(12)));
  return ticks;
}

function logTicks(min, max) {
  const out = [];
  for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) out.push(10 ** e);
  return out;
}

function figure({ id, title, desc, svg, table, className = "" }) {
  return html`<figure class="chart ${className}" id="${id}">
  <figcaption class="chart-title">${title}</figcaption>
  ${svg}
  <details class="chart-data"><summary>Show the data as a table</summary>${table}</details>
</figure>`;
}

function svgOpen(id, width, height, title, desc) {
  return raw(`<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${id}-t ${id}-d" focusable="false">`
    + html`<title id="${id}-t">${title}</title><desc id="${id}-d">${desc}</desc>`);
}

function dataTable(caption, headers, rows) {
  return html`<div class="table-wrap"><table class="data compact"><caption>${caption}</caption>
  <thead><tr>${headers.map((h, i) => html`<th scope="col"${i ? raw(' class="num"') : ""}>${h}</th>`)}</tr></thead>
  <tbody>${rows.map((r) => html`<tr>${r.map((c, i) => (i === 0 ? html`<th scope="row">${c}</th>` : html`<td class="num">${c}</td>`))}</tr>`)}</tbody>
</table></div>`;
}

function legend(series, y, width) {
  if (!series || series.length < 2) return "";
  let x = 0;
  const items = series.map((s) => {
    const out = `<g transform="translate(${x},${y})"><rect class="bar series-${s.key}" width="12" height="12" rx="2"></rect>`
      + html`<text class="chart-label" x="18" y="10">${s.label}</text>`.value + "</g>";
    x += 30 + String(s.label).length * 7;
    return out;
  });
  return raw(`<g class="legend" transform="translate(${Math.max(0, width - x)},0)">${items.join("")}</g>`);
}

// data: [{label, value, series, display}]; series: [{key, label}] for a legend.
export function barChart({ id, title, desc, data, format = (v) => String(v), max = null, labelWidth = 200, width = 680, barHeight = 18,
  gap = 8, series = null, unit = "" }) {
  const rows = data || [];
  const top = series && series.length > 1 ? 24 : 4;
  const height = top + rows.length * (barHeight + gap) + 4;
  const vmax = max ?? Math.max(0, ...rows.map((d) => (typeof d.value === "number" ? d.value : 0))) * 1.05;
  const plotW = width - labelWidth - 80;
  const bars = rows.map((d, i) => {
    const y = top + i * (barHeight + gap);
    const ok = typeof d.value === "number" && Number.isFinite(d.value);
    const w = ok && vmax > 0 ? Math.max(1, (d.value / vmax) * plotW) : 0;
    const shown = d.display ?? (ok ? format(d.value) : "n/a");
    return html`<g>
<title>${d.label}: ${shown}${unit ? ` ${unit}` : ""}</title>
<text class="chart-label" x="${labelWidth - 8}" y="${f1(y + barHeight * 0.72)}" text-anchor="end">${clip(d.label, 30)}</text>
${ok ? html`<rect class="bar series-${d.series || "a"}" x="${labelWidth}" y="${y}" width="${f1(w)}" height="${barHeight}" rx="2"></rect>` : ""}
<text class="chart-value" x="${f1(labelWidth + w + 6)}" y="${f1(y + barHeight * 0.72)}">${shown}</text>
</g>`;
  });
  const svg = html`${svgOpen(id, width, height, title, desc)}${legend(series, 0, width)}${bars}</svg>`;
  const seriesLabel = (k) => (series || []).find((s) => s.key === k)?.label;
  const table = dataTable(title, ["Item", unit ? `Value (${unit})` : "Value"],
    rows.map((d) => [series ? `${d.label} (${seriesLabel(d.series) || d.series})` : d.label, d.display ?? (typeof d.value === "number" ? format(d.value) : "n/a")]));
  return figure({ id, title, desc, svg, table, className: "chart-bar" });
}

// points: [{x, y, label, series}]
export function scatterChart({ id, title, desc, points, xLabel, yLabel, xFormat = (v) => String(v), yFormat = (v) => String(v), logX = false,
  width = 680, height = 380, series = null, yMin = null, yMax = null }) {
  const pts = (points || []).filter((p) => typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y)
    && (!logX || p.x > 0));
  const m = { l: 64, r: 24, t: series && series.length > 1 ? 28 : 12, b: 48 };
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  let x0 = xs.length ? Math.min(...xs) : 0;
  let x1 = xs.length ? Math.max(...xs) : 1;
  if (logX) {
    x0 = 10 ** Math.floor(Math.log10(x0 || 1));
    x1 = 10 ** Math.ceil(Math.log10(x1 || 10));
    if (x1 <= x0) x1 = x0 * 10;
  }
  const xt = logX ? logTicks(x0, x1) : niceTicks(Math.min(0, x0), x1 || 1);
  if (!logX) {
    x0 = xt[0];
    x1 = xt[xt.length - 1];
  }
  const yt = niceTicks(yMin ?? Math.min(...ys, 0), yMax ?? (ys.length ? Math.max(...ys) : 1));
  const y0 = yt[0];
  const y1 = yt[yt.length - 1];
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const sx = (v) => m.l + (logX ? (Math.log10(v) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0)) : (v - x0) / (x1 - x0 || 1)) * pw;
  const sy = (v) => m.t + ph - ((v - y0) / (y1 - y0 || 1)) * ph;
  const grid = html`${yt.map((v) => html`<line class="grid" x1="${m.l}" x2="${m.l + pw}" y1="${f1(sy(v))}" y2="${f1(sy(v))}"></line>
<text class="chart-tick" x="${m.l - 6}" y="${f1(sy(v) + 4)}" text-anchor="end">${yFormat(v)}</text>`)}
${xt.map((v) => html`<line class="grid" y1="${m.t}" y2="${m.t + ph}" x1="${f1(sx(v))}" x2="${f1(sx(v))}"></line>
<text class="chart-tick" y="${m.t + ph + 16}" x="${f1(sx(v))}" text-anchor="middle">${xFormat(v)}</text>`)}`;
  const axes = html`<text class="chart-axis" x="${m.l + pw / 2}" y="${height - 8}" text-anchor="middle">${xLabel}</text>
<text class="chart-axis" transform="translate(14,${m.t + ph / 2}) rotate(-90)" text-anchor="middle">${yLabel}</text>`;
  const dots = pts.map((p) => {
    const cx = sx(p.x);
    const cy = sy(p.y);
    const right = cx < m.l + pw * 0.75;
    return html`<g><title>${p.label}: ${yLabel} ${yFormat(p.y)}, ${xLabel} ${xFormat(p.x)}</title>
<circle class="dot series-${p.series || "a"}" cx="${f1(cx)}" cy="${f1(cy)}" r="5"></circle>
<text class="chart-label small" x="${f1(cx + (right ? 8 : -8))}" y="${f1(cy - 7)}" text-anchor="${right ? "start" : "end"}">${clip(p.label, 22)}</text></g>`;
  });
  const svg = html`${svgOpen(id, width, height, title, desc)}${legend(series, 4, width)}${grid}${axes}${dots}</svg>`;
  const table = dataTable(title, ["Item", xLabel, yLabel], pts.map((p) => [p.label, xFormat(p.x), yFormat(p.y)]));
  return figure({ id, title, desc, svg, table, className: "chart-scatter" });
}

// rows: [{label, before, after, frontier}] on one scale (e.g. 0-100).
export function beforeAfterChart({ id, title, desc, rows, max = 100, unit = "", format = (v) => String(v), labelWidth = 230, width = 680 }) {
  const items = (rows || []).filter((r) => typeof r.after === "number");
  const top = 26;
  const rowH = 26;
  const height = top + items.length * rowH + 30;
  const pw = width - labelWidth - 30;
  const sx = (v) => labelWidth + (Math.max(0, Math.min(v, max)) / max) * pw;
  const ticks = niceTicks(0, max);
  const marks = items.map((r, i) => {
    const y = top + i * rowH + rowH / 2;
    const hasBefore = typeof r.before === "number";
    const hasFrontier = typeof r.frontier === "number";
    return html`<g><title>${r.label}: before ${hasBefore ? format(r.before) : "n/a"}, after ${format(r.after)}${hasFrontier ? `, frontier ${format(r.frontier)}` : ""}</title>
<text class="chart-label" x="${labelWidth - 8}" y="${f1(y + 4)}" text-anchor="end">${clip(r.label, 34)}</text>
${hasBefore ? html`<line class="ba-line" x1="${f1(sx(r.before))}" x2="${f1(sx(r.after))}" y1="${f1(y)}" y2="${f1(y)}"></line>
<circle class="ba-before" cx="${f1(sx(r.before))}" cy="${f1(y)}" r="5"></circle>` : ""}
${hasFrontier ? html`<rect class="ba-frontier" x="${f1(sx(r.frontier) - 4.5)}" y="${f1(y - 4.5)}" width="9" height="9" transform="rotate(45 ${f1(sx(r.frontier))} ${f1(y)})"></rect>` : ""}
<circle class="ba-after" cx="${f1(sx(r.after))}" cy="${f1(y)}" r="5.5"></circle></g>`;
  });
  const axis = html`${ticks.map((v) => html`<line class="grid" x1="${f1(sx(v))}" x2="${f1(sx(v))}" y1="${top - 4}" y2="${top + items.length * rowH}"></line>
<text class="chart-tick" x="${f1(sx(v))}" y="${top + items.length * rowH + 16}" text-anchor="middle">${format(v)}</text>`)}`;
  const key = raw(`<g class="legend" transform="translate(${labelWidth},4)">`
    + '<circle class="ba-before" cx="6" cy="8" r="5"></circle><text class="chart-label" x="16" y="12">before</text>'
    + '<circle class="ba-after" cx="86" cy="8" r="5.5"></circle><text class="chart-label" x="96" y="12">after fine-tuning</text>'
    + '<rect class="ba-frontier" x="222" y="3.5" width="9" height="9" transform="rotate(45 226.5 8)"></rect>'
    + '<text class="chart-label" x="238" y="12">frontier model</text></g>');
  const svg = html`${svgOpen(id, width, height, title, desc)}${key}${axis}${marks}</svg>`;
  const table = dataTable(title, ["Study", `Before${unit ? ` (${unit})` : ""}`, `After${unit ? ` (${unit})` : ""}`, `Frontier${unit ? ` (${unit})` : ""}`],
    items.map((r) => [r.label, typeof r.before === "number" ? format(r.before) : "n/a", format(r.after),
      typeof r.frontier === "number" ? format(r.frontier) : "n/a"]));
  return figure({ id, title, desc, svg, table, className: "chart-ba" });
}

// A small inline bar for a 0..max value (scores in tables).
export function scoreBar(value, max = 1, label = "score") {
  const ok = typeof value === "number" && Number.isFinite(value);
  const w = ok ? Math.max(0, Math.min(1, value / max)) * 100 : 0;
  return html`<svg class="scorebar" viewBox="0 0 100 8" role="img" aria-label="${label} ${ok ? value.toFixed(2) : "n/a"} of ${max}" focusable="false"><rect class="track" width="100" height="8" rx="2"></rect><rect class="fill" width="${f1(w)}" height="8" rx="2"></rect></svg>`;
}
