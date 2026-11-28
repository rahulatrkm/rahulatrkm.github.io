// #/jobs/<id> : status and stage progress, live logs (polling /jobs/{id}/logs?offset=), cancel, and the results: for a
// training job the metrics, charts, gate checks and artifacts; for a profiling job the dataset profile; for a planning
// job a link to the plan (job types are v1.1).

import { html, raw } from "../lib/html.js";
import { fmtDuration, DASH } from "../lib/format.js";
import { pageHeader, href, backendOnly, signInNeeded, loadingBox, errorBox, statusBadge, roleAtLeast, when, notice, kv, resultsView, wireArtifacts,
  artifactsView, profileView } from "./common.js";

export const title = (state) => (state.page?.job ? `Job ${state.page.job.id}` : "Job");
const FINISHED = ["succeeded", "failed", "cancelled"];
const LOG_LIMIT = 2 * 1024 * 1024;
const POLL_MS = 2000;
export const JOB_KINDS = { train: "Training job", profile: "Profiling job", plan: "Planning job", trial: "Research trial" };

export function jobType(job) {
  return job?.type || "train";
}

export function isFinished(job) {
  return Boolean(job) && FINISHED.includes(job.status);
}

async function readLogs(api, jid, P, maxChunks = 32) {
  for (let i = 0; i < maxChunks; i++) {
    const r = await api.jobLogs(jid, P.logOffset || 0);
    if (r && r.text) P.log = (P.log || "") + r.text;
    const moved = r && typeof r.offset === "number" && r.offset !== P.logOffset;
    if (r && typeof r.offset === "number") P.logOffset = r.offset;
    P.logDone = Boolean(r && r.done);
    if (P.logDone || !moved || !r.text) break;
  }
  if ((P.log || "").length > LOG_LIMIT) P.log = `[earlier lines not shown]\n${P.log.slice(-LOG_LIMIT)}`;
}

export async function load(state) {
  if (state.mode !== "backend" || !state.api) return;
  const jid = state.route.params.id;
  const P = state.page;
  try {
    P.job = await state.api.getJob(jid);
  } catch (e) {
    if (e.status === 404) {
      P.job = null;
      return;
    }
    throw e;
  }
  P.log = "";
  P.logOffset = 0;
  await readLogs(state.api, jid, P);
  if (isFinished(P.job)) P.results = await state.api.jobResults(jid).catch(() => null);
  try {
    P.project = await state.api.getProject(P.job.project_id);
  } catch {
    P.project = null;
  }
  if (jobType(P.job) === "plan") {
    try {
      P.planId = (await state.api.listPlans(P.job.project_id))?.items?.find((x) => x.job_id === jid)?.id || null;
    } catch {
      P.planId = null;
    }
  }
}

// What a finished job produced, by type.
export function jobResultsView(state) {
  const P = state.page;
  const job = P.job;
  const type = jobType(job);
  if (!isFinished(job)) {
    return html`<p>${type === "profile" ? "The dataset profile appears here when the job finishes."
      : type === "plan" ? "The plan's options appear on the project page when the job finishes." : "Results appear here when the job finishes."}</p>`;
  }
  if (type === "profile") {
    const prof = P.results && P.results.available !== false ? P.results.profile : null;
    return html`<p>This job profiled a dataset version of <a href="${href(["projects", job.project_id])}">the project</a>${job.status === "succeeded"
      ? ": the project's dataset section shows it with the other versions." : "."}</p>
${prof ? profileView(prof, { idPrefix: "jr-profile", heading: 2 }) : ""}
${P.results?.artifacts?.length ? artifactsView(P.results.artifacts, job.id) : ""}`;
  }
  if (type === "plan") {
    return html`<p>${job.status === "succeeded" ? "This job computed a retraining plan." : "This job tried to compute a retraining plan."}
${P.planId ? html`<a class="btn" href="${href(["projects", job.project_id], { plan: P.planId })}">See the plan and its options</a>`
      : html`<a href="${href(["projects", job.project_id])}">See the project's plans</a>`}</p>
${P.results?.artifacts?.length ? artifactsView(P.results.artifacts, job.id) : ""}`;
  }
  return resultsView(P.results, { jobId: job.id, idPrefix: "jr" });
}

export function stagesView(job, stages) {
  const all = job.stages && job.stages.length ? job.stages : stages;
  const done = new Set(job.progress?.done || []);
  const results = new Map((job.stage_results || []).map((r) => [r.stage, r]));
  const total = job.progress?.total || all.length;
  return html`<p><progress id="job-progress" max="${total}" value="${done.size}" aria-label="Stages done">${done.size} of ${total}</progress>
<span class="meta">${done.size} of ${total} stages done${job.progress?.stage && !isFinished(job) ? `, running ${job.progress.stage}` : ""}</span></p>
<ol class="stages">${all.map((s) => {
    const r = results.get(s);
    const st = r ? r.status : done.has(s) ? "done" : job.progress?.stage === s && !isFinished(job) ? "running" : "pending";
    return html`<li class="stage stage-${st}"><span class="stage-name">${s}</span> ${statusBadge(st)}${r && r.note ? html` <span class="meta">${r.note}</span>` : ""}</li>`;
  })}</ol>`;
}

export function statusView(state) {
  const job = state.page.job;
  const canCancel = roleAtLeast(state, "editor") && ["queued", "running"].includes(job.status);
  return html`<p class="job-status">${statusBadge(job.status)} ${canCancel ? html`<button type="button" class="btn small danger" id="job-cancel">Cancel the job</button>` : ""}</p>
${kv([["Project", state.page.project ? html`<a href="${href(["projects", job.project_id])}">${state.page.project.name}</a>` : html`<a href="${href(["projects", job.project_id])}">${job.project_id}</a>`],
    ["Type", (JOB_KINDS[jobType(job)] || jobType(job)).replace(/ job$/, "").toLowerCase()],
    ["Created", html`${when(job.created_at)}${job.created_by ? ` by ${job.created_by}` : ""}`], ["Started", when(job.started_at)], ["Finished", when(job.finished_at)],
    ["Duration", job.started_at ? fmtDuration(job.started_at, job.finished_at) : DASH], ["Worker", job.worker_id || DASH],
    ["Exit code", job.exit_code ?? DASH], ["Force", job.force ? "yes" : "no"], ["Model location", job.model_location ? html`<code>${job.model_location}</code>` : null]])}
${job.error ? notice("error", html`<p>${job.error}</p>`, { title: "Error" }) : ""}
${stagesView(job, state.backend?.capabilities?.stages || [])}`;
}

export function render(state) {
  const jid = state.route.params.id;
  if (state.mode !== "backend") {
    return backendOnly(state, { title: "Job", what: "A job page follows a job on the platform (training, profiling a dataset or planning a retraining): stage "
      + "progress, live logs, a cancel button and, at the end, the metrics, charts, gate checks and files, the dataset profile or the plan." });
  }
  if (!state.api) return signInNeeded(state, "Job");
  const P = state.page;
  if (P.loading) return String(html`${pageHeader({ title: `Job ${jid}` })}${loadingBox("Loading the job…")}`);
  if (P.error) return String(html`${pageHeader({ title: `Job ${jid}` })}${errorBox(P.error, { title: "The job could not be loaded", retry: true })}`);
  if (!P.job) return String(html`${pageHeader({ title: "Job not found" })}${notice("error", html`<p>No job <code>${jid}</code>.</p>`)}`);
  const job = P.job;
  return String(html`${pageHeader({ title: `Job ${job.id}`, eyebrow: JOB_KINDS[jobType(job)] || "Job" })}
<section aria-labelledby="job-status-h"><h2 id="job-status-h">Status</h2><div id="job-status" aria-live="polite">${statusView(state)}</div>
<p class="field-error" id="job-cancel-error" role="alert"></p></section>
<section aria-labelledby="job-log-h"><h2 id="job-log-h">Log</h2>
<p class="log-tools"><label class="check"><input type="checkbox" id="job-follow" checked> Follow the end of the log</label>
<span class="meta" id="job-log-state">${P.logDone ? "Complete." : "Updating every 2 seconds."}</span></p>
<pre class="log" id="job-log" tabindex="0" aria-label="Job log">${P.log || ""}</pre></section>
<section aria-labelledby="job-results-h"><h2 id="job-results-h">Results</h2>
<div id="job-results-box">${jobResultsView(state)}</div></section>`);
}

export function mount(root, state) {
  const app = state.app;
  const P = state.page;
  if (!state.api || !P.job) {
    root.addEventListener("click", (e) => e.target.closest?.('[data-action="retry"]') && app.reload());
    return null;
  }
  wireArtifacts(root, state);
  const jid = P.job.id;
  const logEl = root.querySelector("#job-log");
  const follow = root.querySelector("#job-follow");
  if (logEl && follow?.checked) logEl.scrollTop = logEl.scrollHeight;
  let stopped = false;
  let timer = null;
  const tick = async () => {
    if (stopped) return;
    try {
      const before = P.job.status;
      const job = await state.api.getJob(jid);
      const prevLen = (P.log || "").length;
      await readLogs(state.api, jid, P, 4);
      if (stopped) return;
      P.job = job;
      const added = (P.log || "").slice(prevLen);
      if (added && logEl) {
        logEl.append(document.createTextNode(added));
        if (follow?.checked) logEl.scrollTop = logEl.scrollHeight;
      }
      const statusEl = root.querySelector("#job-status");
      if (statusEl) statusEl.innerHTML = String(statusView(state));
      const ls = root.querySelector("#job-log-state");
      if (ls) ls.textContent = P.logDone ? "Complete." : "Updating every 2 seconds.";
      if (before !== job.status) app.announce(`Job ${job.status}`);
      if (isFinished(job) && !P.results) {
        P.results = await state.api.jobResults(jid).catch(() => null);
        if (jobType(job) === "plan" && !P.planId) {
          P.planId = (await state.api.listPlans(job.project_id).catch(() => null))?.items?.find((x) => x.job_id === jid)?.id || null;
        }
        const box = root.querySelector("#job-results-box");
        if (box) box.innerHTML = String(jobResultsView(state));
      }
      if (isFinished(job) && P.logDone) return;
    } catch (e) {
      const ls = root.querySelector("#job-log-state");
      if (ls) ls.textContent = `Could not update: ${e.message}${e.requestId ? ` (request ${e.requestId})` : ""}. Retrying.`;
    }
    timer = setTimeout(tick, POLL_MS);
  };
  if (!(isFinished(P.job) && P.logDone)) timer = setTimeout(tick, POLL_MS);
  root.addEventListener("click", async (e) => {
    if (e.target.closest?.('[data-action="retry"]')) return app.reload();
    if (e.target.closest?.("#job-cancel")) {
      if (globalThis.confirm && !globalThis.confirm("Cancel this job? A running job stops at the worker's next heartbeat.")) return;
      try {
        P.job = await state.api.cancelJob(jid);
        const statusEl = root.querySelector("#job-status");
        if (statusEl) statusEl.innerHTML = String(statusView(state));
        app.announce(`Job ${P.job.status}`);
        if (!timer && !stopped) timer = setTimeout(tick, POLL_MS);
      } catch (err) {
        root.querySelector("#job-cancel-error").textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
      }
    }
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
