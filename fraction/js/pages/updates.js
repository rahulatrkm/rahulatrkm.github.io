// #/updates and #/updates/runs/<id> : how the data stays current. Static mode explains the weekly
// workflow and the refresher; backend mode shows refresh status, runs, run details (changes, held
// changes, report), snapshots with Activate, and Refresh now (admins).

import { html, raw, extLink } from "../lib/html.js";
import { fmtInt, fmtNum, DASH, humanize } from "../lib/format.js";
import { numParam, boolParam } from "../router.js";
import { renderMarkdown } from "../lib/markdown.js";
import { SECTION_LABELS } from "../lib/catalog.js";
import { renderPager } from "../lib/table.js";
import { pageHeader, href, signInNeeded, loadingBox, errorBox, statusBadge, roleAtLeast, when, relTime, notice, kv, needsBundle, badge } from "./common.js";

export const title = (state) => (state.route?.params?.id && state.mode === "backend" ? `Refresh run ${state.route.params.id}` : "Data updates");
export const reloadOnQuery = true;
export const SOURCES = [["upstream", "Upstream catalogue (the reviewed repository data)"], ["hf", "Hugging Face model metadata"],
  ["azure-prices", "Azure retail GPU prices"], ["discover", "Discover new models (candidates)"]];
const RUNS_PAGE = 20;
const WORKFLOW_URL = "https://github.com/rahulatrkm/fraction/blob/main/.github/workflows/catalog-refresh.yml";

export async function load(state) {
  if (state.mode !== "backend" || !state.api) return;
  const api = state.api;
  const P = state.page;
  const rid = state.route.params.id;
  if (rid) {
    P.run = await api.refreshRun(rid);
    return;
  }
  const page = numParam(state.route.query, "page", 1, { min: 1, integer: true });
  const [status, runs, snapshots] = await Promise.all([api.refreshStatus(), api.refreshRuns({ limit: RUNS_PAGE, offset: (page - 1) * RUNS_PAGE }), api.snapshots()]);
  Object.assign(P, { status, runs, snapshots });
}

function counts(c) {
  if (!c) return DASH;
  return Object.entries(c).map(([k, v]) => `${humanize(k)} ${fmtInt(v)}`).join(", ");
}

function sourcesSection(b) {
  return html`<section aria-labelledby="up-sources-h"><h2 id="up-sources-h">Where the data comes from</h2>
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="up-ds-cap"><table class="data compact"><caption id="up-ds-cap">Data sources (models, benchmarks, leaderboards)</caption>
<thead><tr><th scope="col">Source</th><th scope="col">Format</th><th scope="col">Key needed</th><th scope="col">Notes</th></tr></thead>
<tbody>${(b.data_sources || []).map((s) => html`<tr><th scope="row">${extLink(s.url, s.name)}</th><td>${s.format || DASH}</td><td>${s.auth_required ? "yes" : "no"}</td><td class="wrap notes">${s.notes || ""}</td></tr>`)}</tbody></table></div>
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="up-ps-cap"><table class="data compact"><caption id="up-ps-cap">GPU price sources</caption>
<thead><tr><th scope="col">Provider</th><th scope="col">Format</th><th scope="col">Key needed</th><th scope="col">Checked</th><th scope="col">Notes</th></tr></thead>
<tbody>${(b.price_sources || []).map((s) => html`<tr><th scope="row">${extLink(s.url, s.provider)}${s.doc_url ? html`<span class="sub">${extLink(s.doc_url, "docs")}</span>` : ""}</th><td>${s.format || DASH}</td>
<td>${s.auth_required ? "yes" : "no"}</td><td>${s.checked || DASH}</td><td class="wrap notes">${s.notes || ""}</td></tr>`)}</tbody></table></div>
</section>`;
}

function asOfTable(b) {
  return html`<div class="table-wrap"><table class="data compact"><caption>Date of the data in each section of this catalogue (as_of)</caption>
<thead><tr><th scope="col">Section</th><th scope="col">As of</th></tr></thead>
<tbody>${Object.entries(b.as_of || {}).filter(([, v]) => v).map(([k, v]) => html`<tr><th scope="row">${SECTION_LABELS[k] || k}</th><td>${v}</td></tr>`)}</tbody></table></div>`;
}

function staticPage(state) {
  const b = state.bundle;
  return String(html`${pageHeader({ title: "Data updates", intro: "Models, prices and benchmark scores change every month, so every fact in the catalogue has a date and a source." })}
<div class="grid-2">
<section class="panel" aria-labelledby="up-weekly-h"><h2 id="up-weekly-h">Weekly, through review</h2>
<p>A GitHub workflow (${extLink(WORKFLOW_URL, "catalog-refresh.yml")}) runs every Monday at 03:00 UTC. It reads Hugging Face model metadata, discovers new
models, refreshes Azure GPU prices, regenerates the docs and opens one pull request with the change report. Nothing changes until someone reviews and merges
it; this published dashboard is rebuilt from the merged data.</p></section>
<section class="panel" aria-labelledby="up-daily-h"><h2 id="up-daily-h">Daily, on the platform</h2>
<p>Teams that run the platform backend also run its refresher service (fraction-refresher). It updates the live data daily, checks every refreshed catalogue before
using it, holds back suspicious changes (such as a GPU price that moved more than 60%) and keeps earlier snapshots so an admin can roll back.</p>
<p><a class="btn" href="${href("/settings", { next: "/updates" })}">Connect a backend</a> to see its refresh runs.</p></section>
</div>
<section aria-labelledby="up-asof-h"><h2 id="up-asof-h">This build</h2>
<p>Built ${b.generated_at} by fraction-ml ${b.fraction_ml_version}${b.public ? ", public edition" : ""}.</p>${asOfTable(b)}</section>
${sourcesSection(b)}`);
}

function changesTable(changes, heldOnly) {
  const rows = (changes || []).filter((c) => !heldOnly || c.held);
  const fmtV = (v) => (v === null || v === undefined ? DASH : typeof v === "object" ? JSON.stringify(v) : String(v));
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="run-changes-cap"><table class="data compact">
<caption id="run-changes-cap">${heldOnly ? "Held changes (listed, not applied)" : "Changes"}: ${fmtInt(rows.length)}</caption>
<thead><tr><th scope="col">Section</th><th scope="col">Item</th><th scope="col">Field</th><th scope="col">Old</th><th scope="col">New</th><th scope="col">Source</th><th scope="col">Applied</th></tr></thead>
<tbody>${rows.length ? rows.map((c) => html`<tr class="${c.held ? "held" : ""}"><td>${c.section}</td><th scope="row"><code>${c.id}</code></th><td><code>${c.field}</code></td>
<td class="wrap">${fmtV(c.old)}</td><td class="wrap">${fmtV(c.new)}</td><td>${c.source && /^https?:/i.test(c.source) ? extLink(c.source, "source") : c.source || DASH}</td>
<td>${c.held ? badge("held", "warning") : badge("applied", "success")}</td></tr>`) : html`<tr><td colspan="7" class="empty">No changes.</td></tr>`}</tbody></table></div>`;
}

function runPage(state) {
  const r = state.page.run;
  const heldOnly = boolParam(state.route.query, "held");
  return String(html`${pageHeader({ title: `Refresh run ${r.id}`, eyebrow: "Data updates", actions: html`<a class="btn" href="${href("/updates")}">All runs</a>` })}
<p>${statusBadge(r.status)} ${humanize(r.trigger)} run${r.created_by ? ` requested by ${r.created_by}` : ""}.</p>
${kv([["Created", when(r.created_at)], ["Started", when(r.started_at)], ["Finished", when(r.finished_at)], ["Refresher", r.refresher_id || DASH],
    ["Requested sources", (r.requested_sources || []).join(", ") || "all"], ["Changed sections", (r.changed_sections || []).join(", ") || "none"],
    ["Changes", `${fmtInt(r.counts?.changes || 0)} (${fmtInt(r.counts?.held || 0)} held)`],
    ["Snapshot", r.snapshot_id ? html`<code>${r.snapshot_id}</code>` : DASH]])}
${r.error ? notice("error", html`<p>${r.error}</p>`, { title: "Error" }) : ""}
${r.validation?.errors?.length ? notice("error", html`<ul>${r.validation.errors.map((x) => html`<li>${x}</li>`)}</ul>`, { title: "Validation errors" }) : ""}
${r.validation?.warnings?.length ? notice("warning", html`<ul>${r.validation.warnings.map((x) => html`<li>${x}</li>`)}</ul>`, { title: "Validation warnings" }) : ""}
<section aria-labelledby="run-src-h"><h2 id="run-src-h">Sources</h2>
<div class="table-wrap"><table class="data compact"><caption>What each source did in this run</caption>
<thead><tr><th scope="col">Source</th><th scope="col">Result</th><th scope="col" class="num">Changes</th><th scope="col" class="num">Requests</th><th scope="col" class="num">Seconds</th><th scope="col">Errors</th></tr></thead>
<tbody>${(r.sources || []).map((s) => html`<tr><th scope="row">${s.name}</th><td>${s.skipped ? badge("skipped", "neutral") : s.ok ? badge("ok", "success") : badge("failed", "danger")}</td>
<td class="num">${fmtInt(s.changes)}</td><td class="num">${fmtInt(s.requests)}</td><td class="num">${fmtNum((s.duration_ms || 0) / 1000, 1)}</td><td class="wrap">${(s.errors || []).join("; ") || DASH}</td></tr>`)}</tbody></table></div></section>
<section aria-labelledby="run-changes-h"><h2 id="run-changes-h">Changes</h2>
<form class="filters" id="run-filter"><label class="check"><input type="checkbox" id="run-held"${heldOnly ? raw(" checked") : ""}> Held changes only</label></form>
${changesTable(r.changes, heldOnly)}</section>
<section aria-labelledby="run-report-h"><h2 id="run-report-h">Report</h2><div class="report">${r.report_md ? raw(renderMarkdown(r.report_md)) : html`<p>No report.</p>`}</div></section>`);
}

export function render(state) {
  return needsBundle(state, () => {
    if (state.mode !== "backend") return staticPage(state);
    if (!state.api) return signInNeeded(state, "Data updates");
    const P = state.page;
    if (P.loading) return String(html`${pageHeader({ title: "Data updates" })}${loadingBox("Loading the refresh status…")}`);
    if (P.error) return String(html`${pageHeader({ title: "Data updates" })}${errorBox(P.error, { title: "The refresh status could not be loaded", retry: true })}`);
    if (state.route.params.id) return P.run ? runPage(state) : String(notice("error", html`<p>No such run.</p>`));
    const s = P.status || {};
    const admin = roleAtLeast(state, "admin");
    const runs = P.runs || { items: [], total: 0 };
    const page = numParam(state.route.query, "page", 1, { min: 1, integer: true });
    const pages = Math.max(1, Math.ceil((runs.total || 0) / RUNS_PAGE));
    return String(html`${pageHeader({ title: "Data updates", intro: "The backend keeps the live catalogue current: its refresher runs on a schedule, each run's changes are checked, and every version is kept as a snapshot." })}
${P.flash ? notice(P.flash.kind, html`<p>${P.flash.text}</p>`) : ""}
<section aria-labelledby="up-status-h"><h2 id="up-status-h">Refresh status</h2>
<div id="up-status" aria-live="polite">${kv([["Scheduled refresh", s.enabled ? `on, every ${fmtNum(s.interval_hours, 1)} hours` : "off"],
      ["Next run", s.next_run_at ? when(s.next_run_at) : DASH], ["Refresher", s.refresher_online ? badge("online", "success") : badge("offline", "danger")],
      ["Running now", s.running ? badge("yes", "info") : "no"], ["New snapshots go live", s.auto_activate ? "automatically" : "after an admin activates them"],
      ["Active snapshot", s.snapshot ? html`<code>${s.snapshot.id}</code> (${s.snapshot.source}, ${relTime(s.snapshot.created_at)})` : "none"],
      ["Last run", s.last_run ? html`${statusBadge(s.last_run.status)} <a href="${href(["updates", "runs", s.last_run.id])}">${s.last_run.id}</a> ${relTime(s.last_run.finished_at || s.last_run.created_at)}` : "none yet"]])}</div>
${admin ? html`<form id="up-refresh" class="panel inline-form" novalidate><fieldset class="checks"><legend>Refresh now: sources (none ticked = the refresher's defaults)</legend>
${SOURCES.map(([k, l]) => html`<label class="check"><input type="checkbox" name="sources" value="${k}"> ${l}</label>`)}</fieldset>
<button type="submit" class="btn primary"${s.running ? raw(" disabled") : ""}>Refresh now</button>${s.running ? html` <span class="meta">A run is already queued or running.</span>` : ""}
<p class="field-error" id="up-refresh-error" role="alert"></p></form>` : html`<p class="meta">Admins can start a refresh and activate snapshots.</p>`}
</section>
<section aria-labelledby="up-runs-h"><h2 id="up-runs-h">Runs</h2>
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="up-runs-cap"><table class="data compact"><caption id="up-runs-cap">Refresh runs, newest first</caption>
<thead><tr><th scope="col">Run</th><th scope="col">Status</th><th scope="col">Trigger</th><th scope="col">Sources</th><th scope="col" class="num">Changes</th><th scope="col" class="num">Held</th><th scope="col">Sections</th><th scope="col">When</th></tr></thead>
<tbody>${runs.items.length ? runs.items.map((r) => html`<tr><th scope="row"><a href="${href(["updates", "runs", r.id])}">${r.id}</a></th><td>${statusBadge(r.status)}</td><td>${r.trigger}</td>
<td>${(r.sources || []).length ? r.sources.map((x, i) => html`${i ? ", " : ""}${x.name}${x.skipped ? " (skipped)" : x.ok ? "" : " (failed)"}`) : (r.requested_sources || []).join(", ") || "default"}</td>
<td class="num">${fmtInt(r.counts?.changes || 0)}</td><td class="num">${fmtInt(r.counts?.held || 0)}</td><td>${(r.changed_sections || []).join(", ") || DASH}</td>
<td>${relTime(r.finished_at || r.created_at)}</td></tr>`) : html`<tr><td colspan="8" class="empty">No refresh has run yet.</td></tr>`}</tbody></table></div>
${renderPager({ id: "runs-pager", page, pages, total: runs.total || 0, start: runs.total ? (page - 1) * RUNS_PAGE + 1 : 0, end: Math.min(runs.total || 0, page * RUNS_PAGE), size: RUNS_PAGE, noun: "runs" })}
</section>
<section aria-labelledby="up-snap-h"><h2 id="up-snap-h">Snapshots</h2>
<p>Every catalogue version the backend has served. Activating an older one rolls the live data back.</p>
<div class="table-wrap" tabindex="0" role="region" aria-labelledby="up-snap-cap"><table class="data compact"><caption id="up-snap-cap">Catalogue snapshots, newest first</caption>
<thead><tr><th scope="col">Snapshot</th><th scope="col">Source</th><th scope="col">Created</th><th scope="col">Counts</th><th scope="col">Run</th><th scope="col">Live</th></tr></thead>
<tbody>${(P.snapshots?.items || []).map((sn) => html`<tr${sn.active ? raw(' class="chosen"') : ""}><th scope="row"><code>${sn.id}</code></th><td>${sn.source}</td><td>${relTime(sn.created_at)}</td>
<td class="wrap">${counts(sn.counts)}</td><td>${sn.run_id ? html`<a href="${href(["updates", "runs", sn.run_id])}">${sn.run_id}</a>` : DASH}</td>
<td>${sn.active ? badge("active", "success") : admin ? html`<button type="button" class="btn small" data-activate="${sn.id}">Activate</button>` : DASH}</td></tr>`)}</tbody></table></div>
<p class="field-error" id="up-activate-error" role="alert"></p>
</section>
<details class="panel"><summary>How the data stays current, and its sources</summary>${asOfTable(state.bundle)}${sourcesSection(state.bundle)}</details>`);
  });
}

export function mount(root, state) {
  const app = state.app;
  const P = state.page;
  let timer = null;
  // Set when this view is replaced: answers that arrive later must not reload whatever page is shown then.
  let stopped = false;
  root.addEventListener("click", async (e) => {
    if (e.target.closest?.('[data-action="retry"]')) return app.reload();
    const pageBtn = e.target.closest?.("[data-page]");
    if (pageBtn && !pageBtn.disabled) return app.setQuery({ page: Number(pageBtn.dataset.page) > 1 ? pageBtn.dataset.page : null });
    const act = e.target.closest?.("[data-activate]");
    if (act) {
      const sid = act.dataset.activate;
      if (globalThis.confirm && !globalThis.confirm(`Make snapshot ${sid} the live catalogue? Everyone using this backend sees its data from now on.`)) return;
      try {
        await state.api.activateSnapshot(sid);
        P.flash = { kind: "success", text: `Snapshot ${sid} is now live.` };
        await app.reloadBundle();
        if (!stopped) app.reload();
      } catch (err) {
        root.querySelector("#up-activate-error").textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
      }
    }
  });
  root.querySelector("#run-held")?.addEventListener("change", (e) => app.setQuery({ held: e.target.checked ? "1" : null }));
  root.querySelector("#up-refresh")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const sources = [...e.target.querySelectorAll('input[name="sources"]:checked')].map((x) => x.value);
    try {
      const run = await state.api.triggerRefresh(sources);
      P.flash = { kind: "success", text: `Refresh run ${run.id} is queued.` };
      if (!stopped) app.reload();
    } catch (err) {
      root.querySelector("#up-refresh-error").textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
    }
  });
  if (state.api && P.status && P.status.running && !state.route.params.id) {
    timer = setTimeout(async () => {
      try {
        const s = await state.api.refreshStatus();
        if (stopped) return;
        if (!s.running) {
          P.flash = { kind: "info", text: `The refresh run finished: ${s.last_run ? s.last_run.status : "done"}.` };
          await app.reloadBundle();
        }
        if (!stopped) app.reload({ quiet: true });
      } catch {
        // try again on the next visit
      }
    }, 5000);
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
