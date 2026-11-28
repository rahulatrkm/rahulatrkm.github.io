// Retraining plans on the project page (docs/PLATFORM_API.md, v1.1): ask the platform for a plan, compare its options
// (a quick baseline, a fine-tune on a subset, all the data, an incremental update) on time, cost and expected quality,
// and run one of them as a training job.

import { html, raw } from "../lib/html.js";
import { fmtHours, fmtMoney, fmtNum, fmtRange, fmtInt, fmtScore, DASH } from "../lib/format.js";
import { scatterChart } from "../lib/charts.js";
import { normalizePlan, picksFor, planRequest, OBJECTIVES, PICKS, KIND_LABELS } from "../lib/plan.js";
import { href, notice, errorBox, statusBadge, relTime, kv, badge, roleAtLeast } from "./common.js";

export const PENDING = ["queued", "running"];

function range(q, fmt) {
  if (!q) return DASH;
  const text = q.lo === q.hi ? fmt(q.lo) : fmtRange(q.lo, q.hi, fmt);
  return q.measured ? html`${text} ${badge("measured", "success")}` : text;
}

function qualityText(o) {
  const q = o.quality;
  if (!q) return DASH;
  const point = q.point ?? (q.lo + q.hi) / 2;
  const span = q.lo !== q.hi ? html` <span class="meta">(${fmtScore(q.lo, 2)}–${fmtScore(q.hi, 2)})</span>` : "";
  const basis = o.qualityBasis ? html` <span class="meta">${{ learning_curve: "learning curve", prior: "published studies", previous_run: "previous run" }[o.qualityBasis]
    || o.qualityBasis}</span>` : "";
  return html`${fmtScore(point, 3)}${span}${q.measured ? html` ${badge("measured", "success")}` : ""}${basis}`;
}

function requestKv(req, bundle) {
  const gpu = req.gpu ? bundle?.gpus?.find((g) => g.id === req.gpu)?.name || req.gpu : null;
  return kv([["Objective", OBJECTIVES[req.objective] || req.objective], ["Hardware", gpu || (typeof req.vram_gb === "number" ? `${fmtNum(req.vram_gb, 0)} GB of GPU memory` : "any")],
    ["Deadline", typeof req.deadline_hours === "number" ? fmtHours(req.deadline_hours) : null], ["Budget", typeof req.budget_usd === "number" ? fmtMoney(req.budget_usd) : null],
    ["Pilot runs", req.pilot ? "yes: a measured learning curve" : "no: expected quality from published studies"],
    ["Incremental", req.previous_job_id ? html`from <a href="${href(["jobs", req.previous_job_id])}">${req.previous_job_id}</a> with dataset <code>${req.new_dataset_id}</code>` : null]]);
}

export function planOptionsTable(plan, { idPrefix = "plan", canRun = false, planId = null } = {}) {
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-cap"><table class="data" id="${idPrefix}-options">
<caption id="${idPrefix}-cap">Retraining options side by side: estimates unless marked measured (ranges are low–high)</caption>
<thead><tr><th scope="col">Option</th><th scope="col">Pick</th><th scope="col" class="num">First result</th><th scope="col" class="num">Training time</th>
<th scope="col">GPU</th><th scope="col" class="num">Training cost</th><th scope="col">Expected quality</th><th scope="col" class="num">Serving, $ per 1M requests</th>
${canRun ? html`<th scope="col"><span class="visually-hidden">Run</span></th>` : ""}</tr></thead>
<tbody>${plan.options.map((o) => {
    const picks = picksFor(plan, o.id);
    return html`<tr${!o.available ? raw(' class="unavailable"') : picks.includes("Recommended") ? raw(' class="chosen"') : ""}><th scope="row">${o.title}
${o.kind && KIND_LABELS[o.kind] && KIND_LABELS[o.kind] !== o.title ? html`<br><span class="meta">${KIND_LABELS[o.kind]}</span>` : ""}
${!o.available ? html`<br><span class="meta">${o.why || "not available on this platform"}</span>` : ""}
${o.warnings.length ? html`<br><span class="meta">⚠ ${o.warnings.join("; ")}</span>` : ""}</th>
<td>${picks.length ? picks.map((p) => html`${badge(p, p === "Recommended" ? "success" : "info")} `) : DASH}</td>
<td class="num">${range(o.firstResultHours, fmtHours)}</td><td class="num">${range(o.wallHours, fmtHours)}</td><td>${o.gpu || DASH}</td>
<td class="num">${range(o.trainingUsd, fmtMoney)}${o.provider ? html`<br><span class="meta">${o.provider}</span>` : ""}</td>
<td>${qualityText(o)}</td><td class="num">${range(o.servingPer1m, fmtMoney)}</td>
${canRun ? html`<td>${o.available ? html`<button type="button" class="btn small${picks.includes("Recommended") ? " primary" : ""}" data-run-option="${o.id}"
data-plan="${planId}">Run this option</button>` : ""}</td>` : ""}</tr>`;
  })}</tbody></table></div>`;
}

function optionDetails(o) {
  const overrides = Object.entries(o.overrides || {});
  return html`<details class="option-details"><summary>${o.title}</summary>
${o.why ? html`<p>${o.why}</p>` : ""}
${o.steps.length ? html`<p class="meta">Steps</p><ol class="compact">${o.steps.map((s) => html`<li>${s}</li>`)}</ol>` : ""}
${o.levers.length ? html`<div class="table-wrap"><table class="data compact"><caption>Levers applied in this option</caption>
<thead><tr><th scope="col">Lever</th><th scope="col">Saving</th><th scope="col">Risk</th></tr></thead>
<tbody>${o.levers.map((l) => html`<tr><th scope="row"><code>${l.name}</code></th><td>${l.saving ?? DASH}</td><td>${l.risk ?? DASH}</td></tr>`)}</tbody></table></div>` : ""}
${o.assumptions.length ? html`<p class="meta">Assumptions</p><ul class="compact">${o.assumptions.map((s) => html`<li>${s}</li>`)}</ul>` : ""}
${o.risks.length ? html`<p class="meta">Risks</p><ul class="compact">${o.risks.map((s) => html`<li>${s}</li>`)}</ul>` : ""}
${overrides.length ? html`<p class="meta">Config changes when it runs (applied to the project's config by the worker)</p>
<ul class="compact">${overrides.map(([k, v]) => html`<li><code>${k}</code> = <code>${typeof v === "string" ? v : JSON.stringify(v)}</code></li>`)}</ul>` : ""}
</details>`;
}

function learningCurveView(lc) {
  if (!lc) return "";
  if (!lc.points.length) {
    return lc.basis === "prior" ? html`<p class="meta">Expected quality comes from published studies (priors), not from this data: plan again with
<em>pilot runs</em> to measure a learning curve.</p>` : "";
  }
  return html`<div class="table-wrap"><table class="data compact"><caption>Learning curve from pilot runs${lc.proxy ? ` (${lc.proxy} proxy)` : ""}: ${lc.metric || "quality"}
by training rows</caption><thead><tr><th scope="col" class="num">Training rows</th><th scope="col" class="num">${lc.metric || "Quality"}</th></tr></thead>
<tbody>${lc.points.map((x) => html`<tr><th scope="row" class="num">${fmtInt(x.n)}</th><td class="num">${fmtScore(x.value, 3)}</td></tr>`)}</tbody></table></div>
${typeof lc.plateauN === "number" ? html`<p class="meta">More data adds little after about ${fmtInt(lc.plateauN)} rows.</p>` : ""}`;
}

export function planView(planRec, state, { idPrefix = "pj-plan", canRun = false } = {}) {
  if (!planRec) return "";
  const p = planRec;
  const head = html`<h3 id="${idPrefix}-h">Plan <code>${p.id}</code> ${statusBadge(p.status)}</h3>
${requestKv(p.request || {}, state.bundle)}
<p class="meta">Requested ${relTime(p.created_at)}${p.created_by ? ` by ${p.created_by}` : ""}${p.job_id ? html` · <a href="${href(["jobs", p.job_id])}">planning job</a>` : ""}</p>`;
  if (PENDING.includes(p.status)) {
    return html`<div class="plan" id="${idPrefix}" aria-labelledby="${idPrefix}-h">${head}${notice("info", html`<p>A worker is computing the options from the dataset
profile and the config${p.request?.pilot ? ", with pilot trainings on small subsets" : ""}. This page updates by itself.</p>`, { title: "Planning" })}</div>`;
  }
  if (p.status === "failed") {
    return html`<div class="plan" id="${idPrefix}" aria-labelledby="${idPrefix}-h">${head}${notice("error", html`<p>${p.error || "The planning job failed."}</p>`,
      { title: "The plan could not be made" })}</div>`;
  }
  const plan = normalizePlan(p.result);
  if (!plan.options.length) return html`<div class="plan" id="${idPrefix}" aria-labelledby="${idPrefix}-h">${head}<p>This plan has no options.</p></div>`;
  const rec = plan.picks.recommended ? plan.options.find((o) => o.id === plan.picks.recommended.id) : null;
  const points = plan.options.filter((o) => o.available && o.quality && o.trainingUsd).map((o) => ({ x: Math.max(0.01, (o.trainingUsd.lo + o.trainingUsd.hi) / 2),
    y: o.quality.point ?? (o.quality.lo + o.quality.hi) / 2, label: o.title, series: picksFor(plan, o.id).includes("Recommended") ? "b" : "a" }));
  return html`<div class="plan" id="${idPrefix}" aria-labelledby="${idPrefix}-h">${head}
${!plan.known && plan.schema ? notice("warning", html`<p>This plan uses the schema <code>${plan.schema}</code>; the dashboard knows fraction.plan/1 and
fraction.plan/1, so some figures may be missing.</p>`) : ""}
${rec ? notice("success", html`<p><strong>${rec.title}</strong>${plan.picks.recommended.why || rec.why ? html`: ${plan.picks.recommended.why || rec.why}` : ""}</p>
<p class="meta">${PICKS.filter(([k]) => k !== "recommended" && plan.picks[k]).map(([k, label]) => html`${label}: ${plan.options.find((o) => o.id === plan.picks[k].id)?.title}. `)}</p>`,
    { title: "Recommended" }) : ""}
${plan.warnings.length ? notice("warning", html`<ul>${plan.warnings.map((w) => html`<li>${w}</li>`)}</ul>`) : ""}
${planOptionsTable(plan, { idPrefix, canRun, planId: p.id })}
${points.length > 1 ? scatterChart({ id: `${idPrefix}-chart`, title: "Expected quality against training cost", desc: "Each point is an option of this plan: "
  + "its expected quality against the middle of its training cost range. Up and to the left is better.", points, xLabel: "training cost (USD)",
  yLabel: "expected quality", xFormat: (v) => fmtMoney(v), yFormat: (v) => fmtScore(v, 2), logX: true,
  series: [{ key: "b", label: "recommended" }, { key: "a", label: "other options" }], yMax: 1 }) : ""}
${learningCurveView(plan.learningCurve)}
${plan.options.map(optionDetails)}
${plan.notes.length ? html`<ul class="notes">${plan.notes.map((n) => html`<li>${n}</li>`)}</ul>` : ""}
</div>`;
}

function plansTable(items, selectedId) {
  if (!items.length) return html`<p>No plans yet.</p>`;
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="pj-plans-cap"><table class="data compact">
<caption id="pj-plans-cap">Retraining plans of this project, newest first</caption>
<thead><tr><th scope="col">Plan</th><th scope="col">Status</th><th scope="col">Objective</th><th scope="col">Requested</th><th scope="col">By</th></tr></thead>
<tbody>${items.map((x) => html`<tr${x.id === selectedId ? raw(' class="chosen"') : ""}><th scope="row">${x.id === selectedId ? html`<code>${x.id}</code> <span class="meta">(shown)</span>`
    : html`<button type="button" class="link" data-view-plan="${x.id}">${x.id}</button>`}</th>
<td>${statusBadge(x.status)}</td><td>${OBJECTIVES[x.request?.objective] || x.request?.objective || DASH}</td><td>${relTime(x.created_at)}</td><td>${x.created_by || DASH}</td></tr>`)}</tbody></table></div>`;
}

function planForm(state, P) {
  const f = P.planForm || {};
  const opt = (v, l, cur) => html`<option value="${v}"${String(v) === String(cur ?? "") ? raw(" selected") : ""}>${l}</option>`;
  const finished = (P.jobs?.items || []).filter((j) => (j.type || "train") === "train" && j.status === "succeeded");
  const ready = (P.datasets?.items || []).filter((v) => v.status === "ready");
  return html`<form id="pj-plan-form" class="panel form-grid" novalidate aria-labelledby="pj-plan-form-h">
<h3 id="pj-plan-form-h" class="span-all">Plan a retraining</h3>
<div class="field"><label for="pj-plan-objective">Objective</label><select id="pj-plan-objective" name="objective">
${Object.entries(OBJECTIVES).map(([k, l]) => opt(k, l, f.objective || "balanced"))}</select></div>
<div class="field"><label for="pj-plan-gpu">GPU</label><select id="pj-plan-gpu" name="gpu">${opt("", "Any, or the memory below", f.gpu)}
${(state.bundle?.gpus || []).map((g) => opt(g.id, g.name, f.gpu))}</select></div>
<div class="field"><label for="pj-plan-vram">GPU memory (GB)</label><input id="pj-plan-vram" name="vram_gb" type="number" min="1" step="1" value="${f.vram_gb ?? ""}" placeholder="any"></div>
<div class="field"><label for="pj-plan-deadline">Deadline (hours)</label><input id="pj-plan-deadline" name="deadline_hours" type="number" min="0.1" step="0.1" value="${f.deadline_hours ?? ""}" placeholder="none"></div>
<div class="field"><label for="pj-plan-budget">Budget (USD)</label><input id="pj-plan-budget" name="budget_usd" type="number" min="0" step="1" value="${f.budget_usd ?? ""}" placeholder="none"></div>
<div class="field span-all"><label class="check"><input type="checkbox" name="pilot" value="1"${f.pilot ? raw(" checked") : ""}> Run pilot trainings on small subsets
to measure a learning curve (slower to plan; better quality estimates)</label></div>
${finished.length && ready.length ? html`<fieldset class="span-all"><legend>Incremental retraining (optional): continue a trained model with new data</legend><div class="form-grid">
<div class="field"><label for="pj-plan-prev">Previous training job</label><select id="pj-plan-prev" name="previous_job_id">${opt("", "None: train from the base model", f.previous_job_id)}
${finished.map((j) => opt(j.id, `${j.id} (finished ${String(j.finished_at || "").slice(0, 10)})`, f.previous_job_id))}</select></div>
<div class="field"><label for="pj-plan-newds">New data (dataset version)</label><select id="pj-plan-newds" name="new_dataset_id">${opt("", "Choose a version", f.new_dataset_id)}
${ready.map((v) => opt(v.id, `version ${v.version}: ${v.source}`, f.new_dataset_id))}</select></div></div></fieldset>` : ""}
<p class="field-error span-all" id="pj-plan-error" role="alert">${P.planSubmitError || ""}</p>
<div class="actions span-all"><button type="submit" class="btn primary"${P.planning ? raw(" disabled") : ""}>${P.planning ? "Asking for a plan…" : "Plan retraining"}</button></div>
</form>`;
}

// The project page's section. P: the page state (plans, plan, jobs, datasets, planForm, planning).
export function plansSection(state, P) {
  const canEdit = roleAtLeast(state, "editor");
  if (P.plans === null) {
    return html`<section aria-labelledby="pj-plans-h"><h2 id="pj-plans-h">Retraining plans</h2>
<p>This backend does not offer retraining plans (an API older than v1.1).</p></section>`;
  }
  const items = P.plans?.items || [];
  return html`<section aria-labelledby="pj-plans-h"><h2 id="pj-plans-h">Retraining plans</h2>
<p>Which way of (re)training is fastest, cheapest or best for this data? A worker compares a quick TF-IDF baseline, a fine-tune on a subset, all the
data and, after a first model, an incremental update, from the dataset profile, the config and your hardware, deadline and budget.</p>
${P.planError ? errorBox(P.planError, { title: "The plan could not be loaded" }) : ""}
${planView(P.plan, state, { canRun: canEdit })}
<p class="field-error" id="pj-run-error" role="alert">${P.runError || ""}</p>
${plansTable(items, P.plan?.id || null)}
${canEdit ? planForm(state, P) : ""}
</section>`;
}

export function wirePlans(root, state, P, pid) {
  const app = state.app;
  root.addEventListener("click", async (e) => {
    const view = e.target.closest?.("[data-view-plan]");
    if (view && root.contains(view)) {
      try {
        P.plan = await state.api.getPlan(view.dataset.viewPlan);
        P.planError = null;
      } catch (err) {
        P.planError = err;
      }
      app.setQuery({ plan: view.dataset.viewPlan });
      return;
    }
    const run = e.target.closest?.("[data-run-option]");
    if (!run || !root.contains(run)) return;
    const option = run.dataset.runOption;
    P.runError = null;
    if (globalThis.confirm && !globalThis.confirm(`Launch a training job with the option "${option}" of this plan?`)) return;
    run.disabled = true;
    try {
      const job = await state.api.runPlanOption(run.dataset.plan, option);
      app.navigate(["jobs", job.id]);
    } catch (err) {
      const hint = { job_active: "Wait for the running training job or cancel it.", plan_not_ready: "Wait until the plan is ready.",
        no_config: "Save a config first.", no_dataset: "A ready dataset is needed." }[err.code] || "";
      P.runError = `${err.message}${hint ? ` ${hint}` : ""}${err.requestId ? ` (request ${err.requestId})` : ""}`;
      app.rerender({ focus: "#pj-run-error" });
    }
  });
  root.querySelector("#pj-plan-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const values = Object.fromEntries(["objective", "gpu", "vram_gb", "deadline_hours", "budget_usd", "previous_job_id", "new_dataset_id"]
      .map((k) => [k, form.querySelector(`[name="${k}"]`)?.value ?? ""]));
    values.pilot = Boolean(form.querySelector('[name="pilot"]')?.checked);
    P.planForm = values;
    if (values.previous_job_id && !values.new_dataset_id) {
      P.planSubmitError = "Choose the new data (a dataset version) for an incremental retraining.";
      app.rerender({ focus: "#pj-plan-newds" });
      return;
    }
    P.planSubmitError = null;
    P.planning = true;
    app.rerender();
    try {
      const r = await state.api.createPlan(pid, planRequest(values));
      P.plan = r.plan;
      P.planError = null;
      app.announce("Plan requested: a worker is computing it");
      P.planning = false;
      await app.setQuery({ plan: r.plan.id });
      app.reload({ quiet: true });
    } catch (err) {
      P.planning = false;
      const hint = { no_dataset: "Upload or import a dataset first.", no_config: "Save a config first." }[err.code] || "";
      const details = Array.isArray(err.details) ? err.details.map((d) => `${d.field}: ${d.message}`).join("; ") : "";
      P.planSubmitError = `${err.message}${details ? ` (${details})` : ""}${hint ? ` ${hint}` : ""}${err.requestId ? ` (request ${err.requestId})` : ""}`;
      app.rerender({ focus: "#pj-plan-error" });
    }
  });
}
