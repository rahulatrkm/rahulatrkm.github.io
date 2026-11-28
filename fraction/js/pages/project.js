// #/projects/<id> : one project: its dataset versions and profile (with "Connect a large dataset": import by link or a
// resumable upload), the config (view or edit, with the API's validation errors next to the fields), retraining plans,
// jobs of every type and the latest results.

import { html, raw } from "../lib/html.js";
import { fmtDuration, DASH } from "../lib/format.js";
import { isImporting } from "../lib/datasets.js";
import { pageHeader, href, backendOnly, signInNeeded, loadingBox, errorBox, statusBadge, roleAtLeast, relTime, when, notice, kv, profileView,
  resultsView, wireArtifacts } from "./common.js";
import { checksView } from "./onboard.js";
import { largeDataPanel, wireLargeData, versionsTable, newLargeData, savedUploads, uploadSessions } from "./largedata.js";
import { plansSection, wirePlans, PENDING } from "./plans.js";

export const title = (state) => state.page?.project?.name || "Project";
const STAGES = ["prepare", "baseline", "train", "eval", "benchmark", "card", "gate", "report"];
export const JOB_TYPES = { train: "Training", profile: "Profiling", plan: "Planning", trial: "Research trial" };
const POLL_MS = [4000, 4000, 4000, 8000, 8000, 15000];

async function orNull(promise) {
  try {
    return await promise;
  } catch (e) {
    if (e && e.status === 404) return null;
    throw e;
  }
}

export async function load(state) {
  if (state.mode !== "backend" || !state.api) return;
  const api = state.api;
  const pid = state.route.params.id;
  const project = await orNull(api.getProject(pid));
  state.page.project = project;
  if (!project) return;
  const P = state.page;
  // datasets and plans are v1.1: null when the backend does not offer them.
  const [dataset, config, jobs, results, datasets, plans] = await Promise.all([orNull(api.getDataset(pid)), orNull(api.getConfig(pid)),
    api.listJobs({ project_id: pid, limit: 20 }), orNull(api.projectResults(pid)), orNull(api.listDatasets(pid)), orNull(api.listPlans(pid))]);
  Object.assign(P, { dataset, config, jobs, results, datasets, plans });
  if (!P.yamlEdited) P.yaml = config ? config.config_yaml : "";
  if (!P.large) P.large = newLargeData();
  const planId = state.route.query.plan || plans?.items?.[0]?.id || null;
  P.planError = null;
  try {
    P.plan = planId ? await orNull(api.getPlan(planId)) : null;
  } catch (e) {
    P.plan = null;
    P.planError = e;
  }
  P.sample = dataset ? (await orNull(api.getDatasetSample(pid, 10)))?.items || null : null;
  // How much of each unfinished upload (saved in this browser) the backend already has.
  P.savedUploads = {};
  if (datasets) {
    const sessions = uploadSessions(state);
    for (const s of savedUploads(state, pid)) {
      try {
        const u = await api.getUpload(s.upload_id);
        if (u.complete) sessions.drop(s.key);
        else P.savedUploads[s.key] = u.bytes_received;
      } catch (e) {
        if (e && e.status === 404) sessions.drop(s.key);
      }
    }
  }
}

function pending(P) {
  return isImporting(P.datasets?.items) || (P.plans?.items || []).some((x) => PENDING.includes(x.status)) || PENDING.includes(P.plan?.status);
}

// The dataset's own columns when there is one (the new file usually has the same), else free text.
function columnField(id, name, label, dataset) {
  const cols = dataset?.columns || [];
  if (!cols.length) return html`<div class="field"><label for="${id}">${label} (optional)</label><input id="${id}" name="${name}" autocomplete="off" placeholder="detect"></div>`;
  return html`<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${name}"><option value="">Detect</option>
${cols.map((c) => html`<option value="${c}">${c}</option>`)}</select></div>`;
}

function jobsTable(jobs) {
  const items = jobs?.items || [];
  if (!items.length) return html`<p>No jobs yet.</p>`;
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="pj-jobs-cap"><table class="data compact">
<caption id="pj-jobs-cap">Jobs of this project, newest first</caption>
<thead><tr><th scope="col">Job</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Progress</th><th scope="col">Started</th><th scope="col">Duration</th><th scope="col">By</th></tr></thead>
<tbody>${items.map((j) => html`<tr><th scope="row"><a href="${href(["jobs", j.id])}">${j.id}</a></th><td>${JOB_TYPES[j.type || "train"] || j.type}</td><td>${statusBadge(j.status)}</td>
<td>${j.progress ? `${(j.progress.done || []).length} of ${j.progress.total || (j.stages || []).length}${j.progress.stage ? ` (${j.progress.stage})` : ""}` : DASH}</td>
<td>${relTime(j.started_at || j.created_at)}</td><td>${j.started_at ? fmtDuration(j.started_at, j.finished_at) : DASH}</td><td>${j.created_by || DASH}</td></tr>`)}</tbody></table></div>`;
}

export function render(state) {
  const pid = state.route.params.id;
  if (state.mode !== "backend") return backendOnly(state, { title: "Project", what: "A project page shows its dataset profile, the fraction-ml config, its training jobs and the latest results." });
  if (!state.api) return signInNeeded(state, "Project");
  const P = state.page;
  if (P.loading) return String(html`${pageHeader({ title: "Project" })}${loadingBox("Loading the project…")}`);
  if (P.error) return String(html`${pageHeader({ title: "Project" })}${errorBox(P.error, { title: "The project could not be loaded", retry: true })}`);
  const p = P.project;
  if (!p) return String(html`${pageHeader({ title: "Project not found" })}${notice("error", html`<p>No project <code>${pid}</code>. <a href="${href("/projects")}">All projects</a></p>`)}`);
  const canEdit = roleAtLeast(state, "editor");
  const canDelete = roleAtLeast(state, "admin") || p.created_by === state.backend?.me?.name;
  const active = ["queued", "running", "cancelling"].includes(p.last_job?.status);
  const dis = canEdit ? "" : raw(" disabled");
  const importing = (P.datasets?.items || []).filter((v) => v.status === "importing");
  const maxMb = state.backend?.capabilities?.max_upload_mb || null;
  return String(html`${pageHeader({ title: p.name, eyebrow: "Project", intro: p.description || null,
    actions: html`${statusBadge(p.status)} <a class="btn" href="${href("/onboard", { project: p.id })}">Configure with the wizard</a>` })}
${kv([["ID", html`<code>${p.id}</code>`], ["Task", p.task || DASH], ["Created", html`${when(p.created_at)}${p.created_by ? ` by ${p.created_by}` : ""}`], ["Updated", when(p.updated_at)]])}
${canEdit ? html`<details class="panel"><summary>Edit name, task and description</summary>
<form id="pj-edit" class="form-grid" novalidate>
<div class="field"><label for="pj-name">Name</label><input id="pj-name" name="name" maxlength="80" value="${p.name}" required></div>
<div class="field span-2"><label for="pj-task">Task</label><input id="pj-task" name="task" maxlength="2000" value="${p.task || ""}"></div>
<div class="field span-all"><label for="pj-desc">Description</label><textarea id="pj-desc" name="description" rows="2" maxlength="2000">${p.description || ""}</textarea></div>
<p class="field-error span-all" id="pj-edit-error" role="alert"></p>
<div class="actions span-all"><button class="btn primary" type="submit">Save</button></div></form></details>` : ""}
<section aria-labelledby="pj-data-h"><h2 id="pj-data-h">Dataset</h2>
${versionsTable(P.datasets?.items, { idPrefix: "pj-versions", currentId: P.dataset?.id || null })}
${importing.length ? notice("info", html`<p>${importing.map((v, i) => html`${i ? " " : ""}Version ${v.version} (<code>${v.source}</code>) is being profiled on a worker.`)}
This page updates by itself.</p>`, { title: "Profiling" }) : ""}
${P.dataset ? profileView(P.dataset, { idPrefix: "pj-profile", sample: P.sample }) : html`<p>No dataset uploaded yet.</p>`}
${canEdit ? html`<form id="pj-upload" class="inline-form panel" novalidate><div class="field"><label for="pj-file">${P.dataset ? "Replace the dataset" : "Upload a dataset"} (CSV, TSV, JSONL or JSON${maxMb
    ? `, up to ${maxMb} MB` : ""})</label>
<input id="pj-file" name="file" type="file" accept=".csv,.tsv,.jsonl,.ndjson,.json"></div>
${columnField("pj-text-col", "text_col", "Text column", P.dataset)}
${columnField("pj-label-col", "label_col", "Label column", P.dataset)}
<button type="submit" class="btn">Upload</button><p class="field-error" id="pj-upload-status" role="status"></p></form>` : ""}
${P.datasets === null ? notice("info", html`<p>This backend takes single uploads only: importing by link and resumable uploads need platform API v1.1.</p>`)
    : largeDataPanel(state, P.large || newLargeData(), { idPrefix: "pj-large", pid: p.id, canEdit, heading: 3, received: P.savedUploads || {} })}
</section>
<section aria-labelledby="pj-config-h"><h2 id="pj-config-h">Config</h2>
${P.config ? html`${kv([["Model", P.config.summary?.model], ["Method", P.config.summary?.method], ["Labels", (P.config.summary?.labels || []).join(", ")],
    ["Positive label", P.config.summary?.positive_label], ["Epochs", P.config.summary?.epochs], ["Compared against", (P.config.summary?.frontier || []).join(", ") || "nothing"],
    ["Saved", html`${when(P.config.updated_at)}${P.config.updated_by ? ` by ${P.config.updated_by}` : ""}`]])}
${P.config.warnings?.length ? notice("warning", html`<ul>${P.config.warnings.map((w) => html`<li>${w}</li>`)}</ul>`, { title: "Warnings" }) : ""}`
    : html`<p>No config yet. <a href="${href("/onboard", { project: p.id })}">Generate one with the wizard</a> or write it below.</p>`}
<div class="field"><label for="pj-yaml">config.yaml</label><textarea id="pj-yaml" class="code yaml" rows="24" spellcheck="false"${canEdit ? "" : raw(" readonly")}>${P.yaml || ""}</textarea></div>
<div id="pj-yaml-checks" aria-live="polite">${P.yaml ? checksView(P.yaml, P.saveError) : ""}</div>
${P.saveError ? errorBox(P.saveError, { title: "The backend did not accept the config" }) : ""}
${P.saved ? notice("success", html`<p>Saved.</p>`) : ""}
${canEdit ? html`<p><button type="button" class="btn primary" id="pj-save"${P.saving ? raw(" disabled") : ""}>${P.saving ? "Saving…" : "Save the config"}</button></p>` : ""}
</section>
${plansSection(state, P)}
<section aria-labelledby="pj-jobs-h"><h2 id="pj-jobs-h">Jobs</h2>
${jobsTable(P.jobs)}
${canEdit ? html`<form id="pj-launch" class="panel" novalidate><fieldset class="checks"><legend>Stages to run (none ticked = all)</legend>
${STAGES.map((s) => html`<label class="check"><input type="checkbox" name="stages" value="${s}"${dis}> ${s}</label>`)}</fieldset>
<label class="check"><input type="checkbox" name="force" value="1"> Re-run stages whose inputs did not change (force)</label>
<p><button type="submit" class="btn primary"${active ? raw(" disabled") : ""}>Launch a job</button>${active ? html` <span class="meta">A job is already queued or running.</span>` : ""}</p>
<p class="field-error" id="pj-launch-error" role="alert"></p></form>` : ""}
</section>
<section aria-labelledby="pj-results-h"><h2 id="pj-results-h">Latest results</h2>${resultsView(P.results, { idPrefix: "pj-results" })}</section>
${canDelete ? html`<section aria-labelledby="pj-danger-h" class="panel danger"><h2 id="pj-danger-h">Delete the project</h2>
<p>Deletes its dataset, config, jobs, logs and artifacts. It cannot be undone.</p>
<p><button type="button" class="btn danger" id="pj-delete">Delete this project</button></p><p class="field-error" id="pj-delete-error" role="alert"></p></section>` : ""}`);
}

export function mount(root, state) {
  const app = state.app;
  const P = state.page;
  const pid = state.route.params.id;
  if (!state.api || !P.project) {
    root.addEventListener("click", (e) => e.target.closest?.('[data-action="retry"]') && app.reload());
    return null;
  }
  wireArtifacts(root, state);
  let timer = null;
  let poll = null;
  let stopped = false;
  const cleanups = [];
  const yaml = root.querySelector("#pj-yaml");
  yaml?.addEventListener("input", () => {
    P.yaml = yaml.value;
    P.yamlEdited = true;
    P.saved = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const box = root.querySelector("#pj-yaml-checks");
      if (box) box.innerHTML = String(checksView(P.yaml, null));
    }, 300);
  });
  root.addEventListener("click", async (e) => {
    const t = e.target.closest?.("button");
    if (!t || !root.contains(t)) return;
    if (t.dataset.line && yaml) {
      const lines = yaml.value.split("\n");
      let pos = 0;
      for (let i = 0; i < Number(t.dataset.line) - 1 && i < lines.length; i++) pos += lines[i].length + 1;
      yaml.focus();
      yaml.setSelectionRange(pos, pos + (lines[Number(t.dataset.line) - 1] || "").length);
      return;
    }
    if (t.id === "pj-save") {
      P.saving = true;
      P.saveError = null;
      app.rerender();
      try {
        P.config = await state.api.saveConfig(pid, P.yaml);
        P.yaml = P.config.config_yaml;
        P.yamlEdited = false;
        P.saved = true;
        P.project = await state.api.getProject(pid);
        app.announce("Config saved");
      } catch (err) {
        P.saveError = err;
        P.saved = false;
      } finally {
        P.saving = false;
        app.rerender({ focus: P.saveError ? "#pj-yaml-checks" : null });
      }
    }
    if (t.id === "pj-delete") {
      if (globalThis.confirm && !globalThis.confirm(`Delete the project "${P.project.name}" with its dataset, config, jobs and artifacts?`)) return;
      try {
        await state.api.deleteProject(pid);
        app.navigate("/projects");
      } catch (err) {
        root.querySelector("#pj-delete-error").textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
      }
    }
  });
  root.querySelector("#pj-edit")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = new FormData(e.target);
    try {
      P.project = await state.api.updateProject(pid, { name: String(d.get("name") || "").trim(), task: String(d.get("task") || ""),
        description: String(d.get("description") || "") });
      app.rerender();
      app.announce("Project saved");
    } catch (err) {
      root.querySelector("#pj-edit-error").textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
    }
  });
  root.querySelector("#pj-upload")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const file = form.querySelector("#pj-file").files?.[0];
    const status = root.querySelector("#pj-upload-status");
    if (!file) {
      status.textContent = "Choose a file first.";
      return;
    }
    const maxMb = state.backend?.capabilities?.max_upload_mb;
    if (maxMb && file.size > maxMb * 1024 * 1024 && P.datasets) {
      // Too big for one request: hand the file to the resumable upload below.
      Object.assign(P.large, { mode: "upload", file, fileError: null });
      app.rerender({ focus: "#pj-large-upload button[type=submit]" });
      app.announce(`${file.name} is larger than ${maxMb} MB: send it with the resumable upload`);
      return;
    }
    status.textContent = `Uploading ${file.name}…`;
    try {
      await state.api.uploadDataset(pid, file, { filename: file.name, textCol: form.querySelector("#pj-text-col").value.trim() || null,
        labelCol: form.querySelector("#pj-label-col").value.trim() || null });
      app.announce("Dataset uploaded");
      app.reload();
    } catch (err) {
      status.textContent = `${err.message}${err.requestId ? ` (request ${err.requestId})` : ""}`;
    }
  });
  root.querySelector("#pj-launch")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const stages = [...form.querySelectorAll('input[name="stages"]:checked')].map((x) => x.value);
    const force = form.querySelector('input[name="force"]').checked;
    try {
      const job = await state.api.createJob(pid, { stages, force });
      app.navigate(["jobs", job.id]);
    } catch (err) {
      const hint = { no_dataset: "Upload or import a dataset first (a profiled, ready version).", no_config: "Save a config first.",
        job_active: "Wait for the running job or cancel it." }[err.code] || "";
      root.querySelector("#pj-launch-error").textContent = `${err.message}${hint ? ` ${hint}` : ""}${err.requestId ? ` (request ${err.requestId})` : ""}`;
    }
  });
  if (P.large) {
    cleanups.push(wireLargeData(root, state, { idPrefix: "pj-large", ui: P.large, projectId: () => pid, ensureProject: async () => pid,
      onImport: () => app.reload({ quiet: true }), onUploadDone: () => app.reload({ quiet: true }), rerender: (o) => app.rerender(o) }));
  }
  wirePlans(root, state, P, pid);
  // While a version is being profiled or a plan computed: check the two lists, and reload the page when one changes.
  const signature = (d, pl) => JSON.stringify([(d?.items || []).map((v) => [v.id, v.status]), (pl?.items || []).map((x) => [x.id, x.status])]);
  const check = async () => {
    try {
      const [d, pl] = await Promise.all([state.api.listDatasets(pid), state.api.listPlans(pid)]);
      if (stopped) return;
      if (signature(d, pl) !== signature(P.datasets, P.plans)) {
        P.polls = 0;
        app.reload({ quiet: true });
        return;
      }
    } catch {
      // try again a little later
    }
    if (stopped) return;
    P.polls = (P.polls || 0) + 1;
    poll = setTimeout(check, POLL_MS[Math.min(P.polls, POLL_MS.length - 1)]);
  };
  if (pending(P)) poll = setTimeout(check, POLL_MS[Math.min(P.polls || 0, POLL_MS.length - 1)]);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(poll);
    for (const c of cleanups) c?.();
  };
}
