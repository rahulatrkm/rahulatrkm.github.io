// Pieces shared by several pages: headers, notices, badges, the dataset profile view, the job
// results view and the frontier-vs-open comparison.

import { html, raw, extLink } from "../lib/html.js";
import { buildHash } from "../router.js";
import { barChart, scatterChart } from "../lib/charts.js";
import { fmtInt, fmtNum, fmtPct, fmtBytes, fmtMs, fmtMoney, fmtScore, fmtDateTime, fmtRelative, DASH, humanize } from "../lib/format.js";
import { frontierVsOpen, isPercentBenchmark } from "../lib/catalog.js";

export const ROLES = ["viewer", "editor", "admin"];

export function href(path, query) {
  return buildHash(path, query);
}

export function pageHeader({ title, intro = null, actions = null, eyebrow = null }) {
  return html`<header class="page-header">
${eyebrow ? html`<p class="eyebrow">${eyebrow}</p>` : ""}
<h1 tabindex="-1">${title}</h1>
${intro ? html`<p class="lead">${intro}</p>` : ""}
${actions ? html`<div class="actions">${actions}</div>` : ""}
</header>`;
}

export function notice(kind, body, { title = null, role = null } = {}) {
  const r = role || (kind === "error" ? "alert" : "status");
  return html`<div class="notice notice-${kind}" role="${r}">${title ? html`<p class="notice-title">${title}</p>` : ""}${body}</div>`;
}

export function loadingBox(text = "Loading…") {
  return html`<p class="loading" role="status">${text}</p>`;
}

export function errorText(err) {
  if (!err) return "";
  return err.message || String(err);
}

// A backend error with its message and request id (the API's error.message and error.request_id).
export function errorBox(err, { title = "Something went wrong", retry = false } = {}) {
  const id = err && err.requestId;
  return notice("error", html`<p>${errorText(err)}</p>
${err && err.code && err.code !== "error" ? html`<p class="meta">Code: <code>${err.code}</code>${id ? html` · Request ID: <code>${id}</code>` : ""}</p>`
    : id ? html`<p class="meta">Request ID: <code>${id}</code></p>` : ""}
${Array.isArray(err?.details) && err.details.length ? html`<ul>${err.details.map((d) => html`<li><code>${d.field}</code>: ${d.message}</li>`)}</ul>` : ""}
${retry ? html`<p><button type="button" class="btn small" data-action="retry">Try again</button></p>` : ""}`, { title });
}

export function badge(text, kind = "neutral", title = null) {
  return html`<span class="badge badge-${kind}"${title ? html` title="${title}"` : ""}>${text}</span>`;
}

const STATUS_KIND = {
  succeeded: "success", updated: "success", available: "success", online: "success", ok: "success", done: "success", ready: "success",
  passed: "success", configured: "info", data_uploaded: "info", new: "neutral", queued: "info", running: "info", cancelling: "warning",
  pending_review: "warning", no_changes: "neutral", skipped: "neutral", cancelled: "neutral", offline: "neutral", failed: "danger",
  rejected: "danger", retired: "danger", "closed-to-new-customers": "warning", "no-public-price": "neutral", error: "danger",
  importing: "info",
};

export function statusBadge(status) {
  if (!status) return badge("unknown", "neutral");
  return badge(humanize(status), STATUS_KIND[status] || "neutral");
}

export function roleAtLeast(state, role) {
  const mine = state?.backend?.me?.role;
  return ROLES.indexOf(mine) >= ROLES.indexOf(role) && ROLES.indexOf(role) >= 0;
}

export function kv(rows, cls = "kv") {
  const items = rows.filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== "");
  return html`<dl class="${cls}">${items.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
}

export function kpis(items) {
  return html`<ul class="kpis">${items.map((k) => html`<li class="kpi"><span class="kpi-value">${k.value}</span><span class="kpi-label">${k.label}</span>${k.note ? html`<span class="kpi-note">${k.note}</span>` : ""}</li>`)}</ul>`;
}

export function bundleMissing(state) {
  return html`${pageHeader({ title: "Catalogue not loaded" })}${notice("error", html`<p>The catalogue could not be loaded: ${state.bundleError || "unknown error"}.</p>
<p>In development, write it with <code>PYTHONPATH=src python3 -m fraction_ml catalog bundle --public --pretty --out web/data/catalog.json</code>, or connect a backend in <a href="#/settings">Settings</a>.</p>`)}`;
}

export function needsBundle(state, renderFn) {
  if (!state.bundle) return String(state.bundleError ? bundleMissing(state) : loadingBox("Loading the catalogue…"));
  return renderFn();
}

// The inline message shown where the estimator would be: the rest of the page keeps working.
export function engineNotice(state) {
  if (state.engineLoading) return loadingBox("Loading the estimator…");
  if (!state.engine) {
    return notice("warning", html`<p>The cost and model-picking engine (<code>js/engine.js</code>) did not load, so estimates and recommendations are
not available here: ${state.engineError || "unknown error"}.</p><p>Everything else in the dashboard still works. The command-line equivalents are
<code>fraction-ml estimate</code> and <code>fraction-ml recommend</code>.</p>`, { title: "Estimator unavailable" });
  }
  if (!state.catalog) {
    return notice("warning", html`<p>The engine could not read this catalogue: ${state.engineError || "unknown error"}.</p>`, { title: "Estimator unavailable" });
  }
  return null;
}

// Shown above working estimates when js/engine.js reports another interface version than the one this dashboard was written for.
export function engineVersionNote(state) {
  if (!state.engine || !state.catalog || !state.engineWarning) return "";
  return notice("warning", html`<p>${state.engineWarning}. Some figures may be missing; deploy the dashboard and the engine from the same build.</p>`,
    { title: "Estimator version" });
}

export function backendOnly(state, { title, intro, what }) {
  const next = state.route ? state.route.path : "/";
  return String(html`${pageHeader({ title, intro })}
<section class="panel">
<h2>Needs a backend</h2>
<p>${what}</p>
<p>This copy of the dashboard is showing published data only. Connect it to your team's platform backend (fraction-api) to use this page; data
you upload then goes only to that backend.</p>
<p><a class="btn primary" href="${href("/settings", { next })}">Connect a backend</a></p>
</section>`);
}

export function signInNeeded(state, title) {
  return String(html`${pageHeader({ title })}${notice("info", html`<p>This dashboard is served by your platform backend. Enter your API key in
<a href="${href("/settings", { next: state.route?.path || "/" })}">Settings</a> to see projects, jobs and data updates.</p>`, { title: "Sign in" })}`);
}

// -------------------------------------------------------------------------- dataset profile
const PII_LABELS = { email: "Email addresses", phone: "Phone numbers", credit_card: "Card-like numbers", url: "URLs", ip: "IP addresses" };
const APPROX_LABELS = { rows: "rows", duplicates: "duplicates", conflicts: "conflicting labels", pii: "personal data", token_stats: "token counts",
  avg_tokens: "average tokens", labels: "label counts", empty_text: "rows without text" };

// The fields a profile marks as estimated (`approximate: {field: true}`, written by the large-dataset profiler).
export function approximateFields(profile) {
  const a = profile?.approximate;
  if (!a || typeof a !== "object") return [];
  return Object.keys(a).filter((k) => a[k]);
}

export function profileView(profile, { idPrefix = "profile", sample = null, heading = 2 } = {}) {
  if (!profile) return "";
  const H = (text) => raw(`<h${heading + 1}>${html`${text}`}</h${heading + 1}>`);
  const roles = new Map([[profile.text_col, "text"], [profile.label_col, "label"]]);
  if (profile.weight_col) roles.set(profile.weight_col, "weight");
  if (profile.time_col && !roles.has(profile.time_col)) roles.set(profile.time_col, "time");
  if (profile.group_col && !roles.has(profile.group_col)) roles.set(profile.group_col, "group");
  const stats = new Map((profile.column_stats || []).map((c) => [c.name, c]));
  const labels = profile.labels || [];
  const ts = profile.token_stats || {};
  const pii = profile.pii || {};
  const rowsShown = (sample && sample.length ? sample : profile.sample || []).slice(0, 10);
  const labelled = profile.usable_rows ?? profile.labelled_rows ?? labels.reduce((a, l) => a + (l.count || 0), 0);
  const approx = approximateFields(profile);
  const est = (k) => (approx.includes(k) ? "estimated" : null);
  const sources = Array.isArray(profile.sources) ? profile.sources : [];
  return html`<div class="profile" id="${idPrefix}">
${kpis([
    { value: fmtInt(profile.rows), label: "rows", note: profile.truncated ? "first rows only" : est("rows") },
    { value: fmtInt(labelled), label: "labelled rows with text", note: est("labels") },
    { value: fmtInt(labels.length), label: labels.length === 1 ? "label" : "labels" },
    { value: fmtNum(profile.avg_tokens, 1), label: "average tokens per text", note: est("avg_tokens") || est("token_stats") ? "estimated, characters ÷ 4" : "characters ÷ 4" },
    { value: fmtInt(profile.duplicates), label: "duplicate texts", note: est("duplicates") },
    { value: fmtInt(profile.conflicts), label: "conflicting labels", note: est("conflicts") },
  ])}
${approx.length ? notice("info", html`<p>Some figures are estimates${typeof profile.sample_rows === "number" ? ` from a sample of ${fmtInt(profile.sample_rows)} rows`
    : ""}: ${approx.map((k) => APPROX_LABELS[k] || k).join(", ")}. The other counts cover every row.</p>`, { title: "Estimated figures" }) : ""}
${profile.blocking && profile.blocking.length ? notice("error", html`<ul>${profile.blocking.map((b) => html`<li>${b}</li>`)}</ul>`,
    { title: "This file cannot be used yet" }) : ""}
${profile.warnings && profile.warnings.length ? notice("warning", html`<ul>${profile.warnings.map((w) => html`<li>${w}</li>`)}</ul>`, { title: "Warnings" }) : ""}
${profile.time_col || profile.group_col ? html`<p class="meta">Suggested split keys:${profile.time_col ? html` <code>${profile.time_col}</code> for a split by time`
    : ""}${profile.time_col && profile.group_col ? ";" : ""}${profile.group_col ? html` <code>${profile.group_col}</code> to keep each group in one split (no leakage)` : ""}.</p>` : ""}
<div class="grid-2">
<section>
${H("Columns")}
<div class="table-wrap"><table class="data compact"><caption>Columns in ${profile.filename || "the file"}</caption>
<thead><tr><th scope="col">Column</th><th scope="col">Used as</th>${stats.size ? html`<th scope="col">Type</th><th scope="col" class="num">Distinct</th><th scope="col" class="num">Avg. chars</th>` : ""}</tr></thead>
<tbody>${(profile.columns || []).map((c) => {
    const s = stats.get(c);
    return html`<tr><th scope="row"><code>${c}</code></th><td>${roles.has(c) ? badge(roles.get(c), roles.get(c) === "weight" ? "neutral" : "info") : DASH}</td>
${stats.size ? html`<td>${s ? s.kind : DASH}</td><td class="num">${s && s.distinct !== null ? fmtInt(s.distinct) : "> 1,000"}</td><td class="num">${s ? fmtNum(s.avg_chars, 1) : DASH}</td>` : ""}</tr>`;
  })}</tbody></table></div>
${profile.detection && profile.detection.length ? html`<p class="meta">How the columns were chosen:</p><ul class="compact">${profile.detection.map((d) => html`<li>${d}</li>`)}</ul>` : ""}
</section>
<section>
${H("Text length")}
${kv([["Average", `${fmtNum(profile.avg_tokens, 1)} tokens`], ["Median (p50)", `${fmtNum(ts.p50, 1)} tokens`], ["p95", `${fmtNum(ts.p95, 1)} tokens`],
    ["p99", typeof ts.p99 === "number" ? `${fmtNum(ts.p99, 1)} tokens` : null], ["Longest", `${fmtNum(ts.max, 1)} tokens`],
    ["Rows without text", fmtInt(profile.empty_text)]])}
${H("Possible personal data")}
<div class="table-wrap"><table class="data compact"><caption>Rows that contain each kind of personal data (regular expressions, as fraction-ml's scrubber${est("pii")
    ? "; estimated from a sample" : ""})</caption>
<thead><tr><th scope="col">Kind</th><th scope="col" class="num">Rows</th></tr></thead>
<tbody>${Object.keys(PII_LABELS).map((k) => html`<tr><th scope="row">${PII_LABELS[k]}</th><td class="num">${fmtInt(pii[k] || 0)}</td></tr>`)}</tbody></table></div>
</section>
</div>
<section>
${H("Label balance")}
${labels.length ? barChart({ id: `${idPrefix}-labels`, title: "Rows per label", desc: `How many labelled rows each of the ${labels.length} labels has.`,
    data: labels.slice(0, 40).map((l) => ({ label: l.label, value: l.count, display: `${fmtInt(l.count)} (${fmtPct(l.share)})` })), labelWidth: 170 })
    : html`<p>No labels found.</p>`}
${labels.length > 40 ? html`<p class="meta">Showing the 40 most frequent of ${fmtInt(labels.length)} labels.</p>` : ""}
</section>
${rowsShown.length ? html`<section>${H("First rows")}<div class="table-wrap"><table class="data compact"><caption>The first labelled rows (text cut to 500 characters)</caption>
<thead><tr><th scope="col">Label</th><th scope="col">Text</th></tr></thead>
<tbody>${rowsShown.map((r) => html`<tr><th scope="row">${r.label}</th><td class="wrap">${r.text}</td></tr>`)}</tbody></table></div></section>` : ""}
${sources.length > 1 ? html`<details><summary>${fmtInt(sources.length)} files read</summary><ul class="compact">${sources.slice(0, 50).map((x) => html`<li><code>${x.uri}</code>
<span class="meta">${fmtInt(x.rows)} rows, ${fmtBytes(x.bytes)}</span></li>`)}</ul>${sources.length > 50 ? html`<p class="meta">and ${fmtInt(sources.length - 50)} more</p>` : ""}</details>` : ""}
${kv([["Version", profile.version ?? null], ["Source", profile.source ? html`<code>${profile.source}</code>` : null],
    ["Stored", profile.storage ? (profile.storage === "external" ? "where it lives (the workers read it from the source)" : "on the backend") : null],
    ["File", profile.filename], ["Format", profile.format], ["Size", fmtBytes(profile.bytes)],
    ["SHA-256", profile.sha256 ? html`<code class="hash">${profile.sha256}</code>` : null],
    ["Fingerprint", profile.fingerprint ? html`<code class="hash">${profile.fingerprint}</code>` : null],
    ["Profiled", profile.local ? "in this browser" : profile.uploaded_at ? `${fmtDateTime(profile.uploaded_at)}${profile.uploaded_by ? ` by ${profile.uploaded_by}` : ""}${
      typeof profile.elapsed_s === "number" ? ` in ${fmtNum(profile.elapsed_s, 1)} s` : ""}` : null]], "kv meta-kv")}
</div>`;
}

// -------------------------------------------------------------------------- results
const METRIC_COLUMNS = [
  ["accuracy", "Accuracy", fmtScore], ["macro_f1", "Macro F1", fmtScore], ["max_f1", "Max F1", fmtScore], ["f1_at_threshold", "F1 at threshold", fmtScore],
  ["pr_auc", "PR-AUC", fmtScore], ["roc_auc", "ROC-AUC", fmtScore], ["p50_ms", "p50", fmtMs], ["p95_ms", "p95", fmtMs], ["p99_ms", "p99", fmtMs],
  ["throughput_rps", "Requests/s", (v) => fmtNum(v, 1)], ["usd_per_1m_requests", "$ per 1M requests", fmtMoney], ["usd_per_month", "$ per month", fmtMoney],
  ["errors", "Errors", fmtInt],
];

function qualityOf(m) {
  for (const k of ["max_f1", "macro_f1", "f1_at_threshold", "accuracy"]) if (typeof m[k] === "number") return [k, m[k]];
  return [null, null];
}

export function metricsTable(metrics, id = "metrics") {
  const rows = metrics || [];
  const cols = METRIC_COLUMNS.filter(([k]) => rows.some((r) => typeof r[k] === "number"));
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${id}-caption"><table class="data" id="${id}">
<caption id="${id}-caption">Benchmark results: one row per model (self-hosted or API)</caption>
<thead><tr><th scope="col">Model</th><th scope="col">Kind</th>${cols.map(([, label]) => html`<th scope="col" class="num">${label}</th>`)}</tr></thead>
<tbody>${rows.map((r) => html`<tr><th scope="row">${r.model}</th><td>${r.kind === "api" ? "API" : r.kind === "self_hosted" ? "self-hosted" : r.kind || DASH}</td>
${cols.map(([k, , f]) => html`<td class="num">${typeof r[k] === "number" ? f(r[k]) : DASH}</td>`)}</tr>`)}</tbody></table></div>`;
}

export function gateView(gate) {
  if (!gate) return html`<p>No quality gate was configured for this run (set thresholds in the <code>gate</code> section of the config).</p>`;
  return html`<p>${gate.passed ? badge("Gate passed", "success") : badge("Gate failed", "danger")}</p>
<div class="table-wrap"><table class="data compact"><caption>Quality gate checks</caption>
<thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col" class="num">Value</th><th scope="col" class="num">Threshold</th><th scope="col">Message</th></tr></thead>
<tbody>${(gate.checks || []).map((c) => html`<tr><th scope="row"><code>${c.name}</code></th><td>${c.passed ? badge("passed", "success") : badge("failed", "danger")}</td>
<td class="num">${typeof c.value === "number" ? fmtNum(c.value, 4) : DASH}</td><td class="num">${typeof c.threshold === "number" ? fmtNum(c.threshold, 4) : DASH}</td><td>${c.message}</td></tr>`)}</tbody></table></div>`;
}

export function resultsView(results, { jobId = null, idPrefix = "results", heading = 2 } = {}) {
  if (!results || results.available === false) return html`<p>No results yet: they appear when a job finishes the benchmark stage.</p>`;
  const H = (text) => raw(`<h${heading + 1}>${html`${text}`}</h${heading + 1}>`);
  const metrics = results.metrics || [];
  const points = metrics.map((m) => {
    const [, q] = qualityOf(m);
    return { label: m.model, q, lat: m.p50_ms ?? m.p95_ms, cost: m.usd_per_1m_requests, series: m.kind === "api" ? "b" : "a" };
  });
  const qKey = metrics.map(qualityOf).find(([k]) => k)?.[0];
  const qLabel = { max_f1: "max F1", macro_f1: "macro F1", f1_at_threshold: "F1 at threshold", accuracy: "accuracy" }[qKey] || "quality";
  const series = [{ key: "a", label: "self-hosted" }, { key: "b", label: "API" }];
  const jid = jobId || results.job_id;
  return html`<div class="results" id="${idPrefix}">
${kv([["Job", jid ? html`<a href="${href(["jobs", jid])}">${jid}</a>` : null], ["Finished", fmtDateTime(results.finished_at)],
    ["Model location", results.summary?.model_location || results.model_location ? html`<code>${results.summary?.model_location || results.model_location}</code>` : null]])}
${H("Metrics")}
${metrics.length ? metricsTable(metrics, `${idPrefix}-metrics`) : html`<p>No benchmark metrics.</p>`}
${metrics.length ? html`<div class="grid-2">
${scatterChart({ id: `${idPrefix}-quality-latency`, title: `Quality (${qLabel}) against latency`, desc: `Each point is a model: ${qLabel} on the held-out test set against its median latency per request. Up and to the left is better.`,
    points: points.map((p) => ({ x: p.lat, y: p.q, label: p.label, series: p.series })), xLabel: "median latency (ms)", yLabel: qLabel,
    xFormat: (v) => fmtMs(v), yFormat: (v) => fmtScore(v, 2), logX: true, series, yMax: 1 })}
${barChart({ id: `${idPrefix}-cost`, title: "Cost per million requests", desc: "Estimated USD per one million classification requests for each model.",
    data: metrics.filter((m) => typeof m.usd_per_1m_requests === "number").sort((a, b) => a.usd_per_1m_requests - b.usd_per_1m_requests)
      .map((m) => ({ label: m.model, value: m.usd_per_1m_requests, display: fmtMoney(m.usd_per_1m_requests), series: m.kind === "api" ? "b" : "a" })),
    series, labelWidth: 160, unit: "USD" })}
</div>` : ""}
${H("Quality gate")}
${gateView(results.gate)}
${results.summary?.stages?.length ? html`${H("Stages")}<ul class="stage-notes">${results.summary.stages.map((s) => html`<li>${statusBadge(s.status)} <strong>${s.stage}</strong>${s.note ? html`: ${s.note}` : ""}</li>`)}</ul>` : ""}
${H("Artifacts")}
${artifactsView(results.artifacts, jid)}
</div>`;
}

export function artifactsView(artifacts, jobId) {
  if (!artifacts || !artifacts.length) return html`<p>No files were uploaded for this job.</p>`;
  return html`<p class="meta">Files are fetched with your API key and then offered as a download link.</p>
<ul class="artifacts">${artifacts.map((a) => html`<li><button type="button" class="btn small" data-artifact="${a.path}" data-job="${jobId}">Get ${a.path}</button>
<span class="meta">${a.kind} · ${fmtBytes(a.bytes)}</span> <span class="artifact-link" data-artifact-slot="${a.path}"></span></li>`)}</ul>`;
}

// Downloads an artifact through fetch (so the API key stays in a header) and offers a blob link.
export function wireArtifacts(root, state) {
  root.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-artifact]");
    if (!btn || !root.contains(btn) || !state.api) return;
    const path = btn.dataset.artifact;
    const slot = [...root.querySelectorAll("[data-artifact-slot]")].find((s) => s.dataset.artifactSlot === path);
    btn.disabled = true;
    if (slot) slot.textContent = "Downloading…";
    try {
      const { blob, filename } = await state.api.downloadArtifact(btn.dataset.job, path);
      const url = URL.createObjectURL(blob);
      if (slot) {
        slot.textContent = "";
        const a = document.createElement("a");
        a.href = url;
        a.download = filename || path.split("/").pop();
        a.textContent = `Save ${a.download}`;
        a.className = "btn small primary";
        slot.append(a);
        a.focus();
      }
      state.app?.announce(`${path} is ready to save`);
    } catch (err) {
      if (slot) slot.textContent = `Could not download: ${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
    } finally {
      btn.disabled = false;
    }
  });
}

// -------------------------------------------------------------------------- frontier vs open
export function frontierVsOpenView(bundle, { idPrefix = "fvo", heading = 2 } = {}) {
  const rows = frontierVsOpen(bundle);
  if (!rows.length) return html`<p>No benchmark is reported for both frontier and open models in this catalogue.</p>`;
  const H = (text) => raw(`<h${heading + 1}>${html`${text}`}</h${heading + 1}>`);
  const pct = rows.filter((r) => isPercentBenchmark(r.key));
  const fmtB = (key, v) => (typeof v === "number" ? (isPercentBenchmark(key) ? fmtNum(v, 1) : fmtInt(v)) : DASH);
  const modelLink = (m, open) => (open ? html`<a href="${href(["models", m.id])}">${m.name || m.id}</a>` : html`${m.name || m.id}`);
  return html`<div id="${idPrefix}">
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-caption"><table class="data">
<caption id="${idPrefix}-caption">Best frontier and best open-weight scores on the same benchmarks (vendor-reported unless noted in the sources)</caption>
<thead><tr><th scope="col">Benchmark</th><th scope="col">Best frontier models</th><th scope="col" class="num">Best frontier</th><th scope="col">Best open models</th><th scope="col" class="num">Best open</th><th scope="col" class="num">Gap</th></tr></thead>
<tbody>${rows.map((r) => html`<tr><th scope="row">${r.label}</th>
<td>${r.frontier.map((m, i) => html`${i ? ", " : ""}${modelLink(m, false)} (${fmtB(r.key, m.benchmarks[r.key])})`)}</td>
<td class="num">${fmtB(r.key, r.bestFrontier)}</td>
<td>${r.open.map((m, i) => html`${i ? ", " : ""}${modelLink(m, true)} (${fmtB(r.key, m.benchmarks[r.key])})`)}</td>
<td class="num">${fmtB(r.key, r.bestOpen)}</td><td class="num">${typeof r.gap === "number" ? (r.gap > 0 ? "+" : "") + fmtB(r.key, r.gap) : DASH}</td></tr>`)}</tbody></table></div>
${pct.length ? html`${H("Chart")}${barChart({ id: `${idPrefix}-chart`, title: "Best frontier against best open-weight score",
    desc: "For each benchmark, the highest score of any frontier model and of any open-weight model in the catalogue (0 to 100).",
    data: pct.flatMap((r) => [{ label: r.label, value: r.bestFrontier, series: "b", display: fmtB(r.key, r.bestFrontier) },
      { label: r.label, value: r.bestOpen, series: "a", display: fmtB(r.key, r.bestOpen) }]),
    series: [{ key: "b", label: "frontier" }, { key: "a", label: "open" }], max: 100, labelWidth: 150 })}` : ""}
</div>`;
}

export function linkList(urls) {
  const list = (urls || []).filter(Boolean);
  if (!list.length) return html`<p>No sources listed.</p>`;
  return html`<ul class="links">${list.map((u) => html`<li>${extLink(u)}</li>`)}</ul>`;
}

export function relTime(iso) {
  if (!iso) return DASH;
  return html`<time datetime="${iso}" title="${fmtDateTime(iso)}">${fmtRelative(iso)}</time>`;
}

export function when(iso) {
  if (!iso) return DASH;
  return html`<time datetime="${iso}">${fmtDateTime(iso)}</time> <span class="meta">(${fmtRelative(iso)})</span>`;
}
