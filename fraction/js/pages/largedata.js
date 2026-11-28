// "Connect a large dataset" (docs/PLATFORM_API.md, v1.1), shared by the onboarding wizard (step 2) and the project page:
// import by link (https://, hf://datasets/..., path:/...) or a resumable upload with progress, pause and resume. The
// platform's workers then profile the data; the dataset versions table shows where each version stands.

import { html, raw } from "../lib/html.js";
import { fmtBytes, fmtInt, fmtPct, DASH } from "../lib/format.js";
import { parseSource, DATASET_FORMATS, FORMAT_LABELS, SOURCE_EXAMPLES } from "../lib/datasets.js";
import { ResumableUpload, sessionStore, uploadProblem, sessionKey, UPLOAD_ACCEPT } from "../lib/upload.js";
import { uploadSessionStorage } from "../lib/storage.js";
import { href, notice, errorBox, statusBadge, relTime, badge } from "./common.js";

const KIND_LABELS = { https: "HTTPS link", hf: "Hugging Face dataset", path: "Shared storage on the workers" };
const PHASES = { ready: ["Ready", "neutral"], checking: ["Checking the file", "info"], starting: ["Starting", "info"], uploading: ["Uploading", "info"],
  completing: ["Finishing", "info"], paused: ["Paused", "warning"], failed: ["Stopped", "danger"], cancelled: ["Cancelled", "neutral"], done: ["Uploaded", "success"] };

export function newLargeData() {
  return { mode: "link", source: "", format: "", textCol: "", labelCol: "", importing: false, importError: null, file: null, fileError: null };
}

export function uploadSessions(state) {
  return sessionStore(uploadSessionStorage(Boolean(state.connection?.remember)));
}

// Unfinished uploads of this project on this backend that are not running in this tab (they resume when the file is chosen again).
export function savedUploads(state, pid) {
  const base = state.api?.baseUrl || "";
  const running = state.uploads?.get(pid);
  return uploadSessions(state).list((s) => s.project_id === pid && s.base_url === base && (!running || s.key !== running.key));
}

// Starts (or resumes) the upload of a file to a project; it keeps going while the user moves around the dashboard.
export function startUpload(state, pid, file) {
  const prev = state.uploads.get(pid);
  if (prev && prev.active) return prev;
  const up = prev && prev.key === sessionKey({ baseUrl: state.api.baseUrl, projectId: pid, file }) && ["paused", "failed"].includes(prev.state.phase) ? prev
    : new ResumableUpload({ api: state.api, projectId: pid, file, sessions: uploadSessions(state) });
  state.uploads.set(pid, up);
  up.start();
  return up;
}

function eta(s) {
  if (!Number.isFinite(s) || s < 0) return "";
  if (s < 60) return "less than a minute left";
  if (s < 3600) return `about ${Math.round(s / 60)} min left`;
  return `about ${(s / 3600).toFixed(1)} h left`;
}

export function progressText(s) {
  const total = Math.max(1, s.bytes);
  if (s.phase === "checking") return `Checking the file (SHA-256) before sending it: ${fmtPct(s.checked / total, 0)}`;
  if (s.phase === "starting") return s.uploadId ? "Asking the backend which parts it already has…" : "Starting the upload…";
  if (s.phase === "completing") return "All parts sent. The backend is putting the file together…";
  if (s.phase === "done") return s.note || `Uploaded ${fmtBytes(s.bytes)}. A worker is profiling it now.`;
  if (s.phase === "cancelled") return "Cancelled. The parts sent so far are deleted on the backend.";
  const parts = s.parts ? `part ${fmtInt(s.partsDone)} of ${fmtInt(s.parts)}` : "";
  const moving = s.phase === "uploading";
  return [`${fmtPct(s.sent / total, 0)}: ${fmtBytes(s.sent)} of ${fmtBytes(s.bytes)}`, parts, moving && s.speedBps ? `${fmtBytes(s.speedBps)}/s` : "",
    moving ? eta(s.etaS) : ""].filter(Boolean).join(" · ");
}

export function retryText(s) {
  const r = s.retrying;
  if (!r) return "";
  return `${r.part ? `Part ${r.part}` : "A request"} failed (${r.message}); trying again in ${r.seconds} s (attempt ${r.attempt} of ${r.of}).`;
}

export function uploadProgressView(up, { idPrefix }) {
  const s = up.state;
  const p = idPrefix;
  const [label, kind] = PHASES[s.phase] || [s.phase, "neutral"];
  const value = s.phase === "checking" ? s.checked : s.sent;
  const max = Math.max(1, s.bytes);
  return html`<div class="upload-progress" id="${p}-up">
<p><strong>${s.filename}</strong> <span class="meta">${fmtBytes(s.bytes)}</span> ${badge(label, kind)}</p>
<p><progress id="${p}-up-bar" max="${max}" value="${Math.min(value, max)}" aria-label="Upload of ${s.filename}">${fmtPct(value / max, 0)}</progress></p>
<p class="meta" id="${p}-up-text">${progressText(s)}</p>
<p class="meta" id="${p}-up-retry">${retryText(s)}</p>
<p class="visually-hidden" role="status" id="${p}-up-phase">${label}</p>
${s.resumed && s.phase !== "done" ? html`<p class="meta">Resumed: the backend already had part of this file.</p>` : ""}
${s.phase === "failed" ? html`${errorBox(s.error, { title: "The upload stopped" })}<p class="meta">Resume continues with the parts that are missing.</p>` : ""}
${s.phase === "paused" ? html`<p class="meta">Paused. Resume here, or later by choosing the same file again (the backend keeps the parts it has).</p>` : ""}
<p class="actions">${up.active && s.phase !== "completing" ? html`<button type="button" class="btn" data-upload="pause">Pause</button>` : ""}
${["paused", "failed"].includes(s.phase) ? html`<button type="button" class="btn primary" data-upload="resume">Resume</button>` : ""}
${!["done", "cancelled"].includes(s.phase) ? html`<button type="button" class="btn danger" data-upload="cancel">Cancel the upload</button>` : ""}
${["done", "cancelled"].includes(s.phase) ? html`<button type="button" class="btn small" data-upload="dismiss">Dismiss</button>` : ""}</p>
</div>`;
}

export function sourceCheckView(check) {
  if (!check) return "";
  return html`${check.errors.length ? html`<p class="field-error">${check.errors.join(" ")}</p>` : ""}
${check.suggestion ? html`<p><button type="button" class="btn small" data-use-source="${check.suggestion}">Use ${check.suggestion}</button></p>` : ""}
${check.ok ? html`<p class="meta">${badge(KIND_LABELS[check.kind] || check.kind, "info")} ${check.format ? `Format: ${FORMAT_LABELS[check.format]}${check.compression
  ? ` (${check.compression} compressed)` : ""}` : "Format: found by the workers"} · shown as <code>${check.display}</code></p>` : ""}
${check.notes.length ? html`<ul class="hints">${check.notes.map((n) => html`<li>${n}</li>`)}</ul>` : ""}`;
}

function linkForm(ui, p) {
  const check = ui.source ? parseSource(ui.source) : null;
  return html`<form id="${p}-import" class="form-grid" novalidate>
<div class="field span-all"><label for="${p}-source">Link to the data</label>
<input id="${p}-source" name="source" value="${ui.source}" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url"
 placeholder="https://…, hf://datasets/&lt;org&gt;/&lt;name&gt; or path:/…" aria-describedby="${p}-source-hint">
<p class="hint" id="${p}-source-hint">For example ${SOURCE_EXAMPLES.map((x, i) => html`${i ? ", " : ""}<code>${x}</code>`)}. Azure Blob SAS and S3 presigned links are
https links: prefer short-lived, read-only tokens. The backend keeps the link's token to itself.</p></div>
<div class="field"><label for="${p}-format">Format</label><select id="${p}-format" name="format"><option value="">Detect</option>
${DATASET_FORMATS.map((f) => html`<option value="${f}"${ui.format === f ? raw(" selected") : ""}>${FORMAT_LABELS[f]}</option>`)}</select></div>
<div class="field"><label for="${p}-text">Text column (optional)</label><input id="${p}-text" name="text_col" value="${ui.textCol}" autocomplete="off" placeholder="detect"></div>
<div class="field"><label for="${p}-label">Label column (optional)</label><input id="${p}-label" name="label_col" value="${ui.labelCol}" autocomplete="off" placeholder="detect"></div>
<div class="span-all" id="${p}-check" aria-live="polite">${sourceCheckView(check)}</div>
${ui.importError ? html`<div class="span-all">${errorBox(ui.importError, { title: "The import was not accepted" })}</div>` : ""}
<div class="actions span-all"><button type="submit" class="btn primary"${ui.importing ? raw(" disabled") : ""}>${ui.importing ? "Importing…" : "Import"}</button></div>
</form>`;
}

function uploadForm(state, ui, p, pid) {
  const f = ui.file;
  const resumes = Boolean(pid && f && !ui.fileError && uploadSessions(state).get(sessionKey({ baseUrl: state.api?.baseUrl || "", projectId: pid, file: f })));
  const running = pid ? state.uploads?.get(pid) : null;
  const busy = Boolean(running && running.active);
  return html`<form id="${p}-upload" novalidate>
<div class="field"><label for="${p}-file">Data file: CSV, TSV, JSONL, JSON or Parquet (also compressed: .gz, .bz2, .xz or .zst)</label>
<input id="${p}-file" type="file" accept="${UPLOAD_ACCEPT}"${busy ? raw(" disabled") : ""}>
<p class="hint">Sent in parts (16 MB each, as the backend asks), up to the backend's limit (50 GB by default). A part that fails is sent again; if the
connection drops or the page closes, choose the same file again to continue where it stopped. Files up to 1 GB are checksummed (SHA-256) first so
that the backend can check what it received.</p></div>
${f ? html`<p>Selected: <strong>${f.name}</strong> (${fmtBytes(f.size)})</p>` : ""}
${ui.fileError ? html`<p class="field-error" role="alert">${ui.fileError}</p>` : ""}
${resumes ? notice("info", html`<p>An earlier upload of this file was not finished: it continues with the parts the backend does not have yet.</p>`,
    { title: "Resumes where it stopped" }) : ""}
${busy ? html`<p class="meta">An upload to this project is running: wait for it, pause it or cancel it first.</p>` : ""}
<p><button type="submit" class="btn primary"${!f || busy || ui.fileError ? raw(" disabled") : ""}>${resumes ? "Resume the upload" : "Start the upload"}</button></p>
</form>`;
}

function savedUploadsView(list) {
  if (!list.length) return "";
  return notice("info", html`<ul>${list.map((s) => html`<li><strong>${s.filename}</strong> (${fmtBytes(s.bytes)})${typeof s.bytes_received === "number"
    ? html`, ${fmtPct(s.bytes_received / Math.max(1, s.bytes), 0)} on the backend` : ""}. To resume, choose <em>Resumable upload</em> and the same file.
<button type="button" class="btn small" data-discard-upload="${s.key}">Discard it</button></li>`)}</ul>`, { title: "Unfinished uploads" });
}

// The panel. ui: newLargeData(); pid: the project (null in the wizard before one exists).
// received: {session key: bytes the backend has} for the unfinished uploads saved in this browser.
export function largeDataPanel(state, ui, { idPrefix, pid = null, canEdit = true, heading = 3, received = {} }) {
  const p = idPrefix;
  const H = raw(`<h${heading} id="${p}-h">Connect a large dataset</h${heading}>`);
  if (state.mode !== "backend" || !state.api) {
    return html`<section class="panel large-data" id="${p}" aria-labelledby="${p}-h">${H}
<p>Importing by link (<code>https://</code>, <code>hf://datasets/…</code> or <code>path:/…</code>) and resumable uploads of any size need your team's
backend: its workers read the data where it lives, profile it and train on it.</p>
<p><a class="btn" href="${href("/settings", { next: state.route?.path || "/onboard" })}">Connect a backend</a></p>
<p class="meta">Without a backend, use a file from this computer: the browser profiles files of any size from their first 200,000 rows, and nothing
leaves this computer.</p></section>`;
  }
  if (!canEdit) {
    return html`<section class="panel large-data" id="${p}" aria-labelledby="${p}-h">${H}
<p>Editors can import data by link or send large files in resumable parts here. You are signed in as a viewer.</p></section>`;
  }
  const up = pid ? state.uploads?.get(pid) : null;
  const saved = pid ? savedUploads(state, pid).map((s) => ({ ...s, bytes_received: received[s.key] })) : [];
  return html`<section class="panel large-data" id="${p}" aria-labelledby="${p}-h">${H}
<p>For data that is too big for a single upload, or that already lives in cloud storage, on the Hugging Face Hub or on the workers' shared storage. This page
sends only the link, or the file in parts; the platform's workers read the data and profile it, and the profile appears here when it is ready.</p>
<fieldset class="choice"><legend>How</legend>
<label class="check"><input type="radio" name="${p}-mode" value="link"${ui.mode !== "upload" ? raw(" checked") : ""}> Import by link</label>
<label class="check"><input type="radio" name="${p}-mode" value="upload"${ui.mode === "upload" ? raw(" checked") : ""}> Resumable upload from this computer</label>
</fieldset>
${ui.mode === "upload" ? uploadForm(state, ui, p, pid) : linkForm(ui, p)}
${up ? uploadProgressView(up, { idPrefix: p }) : ""}
${savedUploadsView(saved)}
</section>`;
}

// Where an imported or uploaded version stands (the wizard follows one version until it is profiled).
export function importStatusView(version, job = null) {
  if (!version) return "";
  const v = version;
  const jobLink = job ? html` (<a href="${href(["jobs", job.id])}">profiling job</a>)` : "";
  if (v.status === "importing") {
    return notice("info", html`<p>Version ${v.version} from <code>${v.source}</code> is being profiled on a worker${jobLink}. This page updates by
itself; large datasets can take a while.</p>`, { title: "Profiling the data" });
  }
  if (v.status === "failed") {
    return notice("error", html`<p>${v.error || "The profiling job failed."}${jobLink}</p><p>Check the link (and that its token has not expired), then import
it again.</p>`, { title: `Version ${v.version} could not be read` });
  }
  return notice("success", html`<p>Version ${v.version}: ${fmtInt(v.rows)} rows from <code>${v.source}</code>${jobLink}.</p>`, { title: "Profile ready" });
}

export function versionsTable(versions, { idPrefix = "versions", currentId = null } = {}) {
  const items = versions || [];
  if (!items.length) return "";
  return html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${idPrefix}-cap"><table class="data compact" id="${idPrefix}">
<caption id="${idPrefix}-cap">Dataset versions, newest first: training uses the newest ready one</caption>
<thead><tr><th scope="col">Version</th><th scope="col">Source</th><th scope="col">Stored</th><th scope="col">Format</th><th scope="col" class="num">Rows</th>
<th scope="col" class="num">Size</th><th scope="col">Status</th><th scope="col">Added</th></tr></thead>
<tbody>${items.map((v) => html`<tr${v.id === currentId ? raw(' class="chosen"') : ""}><th scope="row">${v.version}${v.id === currentId
    ? html` <span class="meta">(in use)</span>` : ""}</th>
<td class="wrap"><code>${v.source}</code></td><td>${v.storage === "external" ? "where it lives" : "on the backend"}</td><td>${FORMAT_LABELS[v.format] || v.format || DASH}</td>
<td class="num">${fmtInt(v.rows)}</td><td class="num">${fmtBytes(v.bytes)}</td>
<td>${statusBadge(v.status)}${v.status === "importing" ? html` <span class="meta">profiling</span>` : ""}${v.error ? html`<br><span class="meta">${v.error}</span>` : ""}</td>
<td>${relTime(v.created_at)}${v.created_by ? html` <span class="meta">by ${v.created_by}</span>` : ""}</td></tr>`)}</tbody></table></div>`;
}

// Event wiring. ctx: {idPrefix, ui, projectId(): pid|null, ensureProject(): Promise<pid>, onImport(result), onUploadDone(result),
// rerender(opts)}. Returns a cleanup function.
export function wireLargeData(root, state, ctx) {
  const p = ctx.idPrefix;
  const ui = ctx.ui;
  const app = state.app;
  let timer = null;
  let unsubscribe = null;
  root.addEventListener("change", (e) => {
    const t = e.target;
    if (t.name === `${p}-mode`) {
      ui.mode = t.value === "upload" ? "upload" : "link";
      ctx.rerender({ focus: `input[name="${p}-mode"]:checked` });
    } else if (t.id === `${p}-format`) ui.format = t.value;
    else if (t.id === `${p}-file`) {
      const file = t.files && t.files[0];
      ui.file = file || null;
      ui.fileError = file ? uploadProblem(file) : null;
      ctx.rerender({ focus: `#${p}-file` });
    }
  });
  root.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === `${p}-source`) {
      ui.source = t.value;
      ui.importError = null;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const box = root.querySelector(`#${p}-check`);
        if (box) box.innerHTML = String(sourceCheckView(ui.source ? parseSource(ui.source) : null));
      }, 250);
    } else if (t.id === `${p}-text`) ui.textCol = t.value;
    else if (t.id === `${p}-label`) ui.labelCol = t.value;
  });
  root.addEventListener("click", async (e) => {
    const t = e.target.closest?.("[data-use-source], [data-upload], [data-discard-upload]");
    if (!t || !root.contains(t)) return;
    const pid = ctx.projectId();
    if (t.dataset.useSource) {
      ui.source = t.dataset.useSource;
      ctx.rerender({ focus: `#${p}-source` });
      return;
    }
    if (t.dataset.discardUpload) {
      const sessions = uploadSessions(state);
      const entry = sessions.list((s) => s.key === t.dataset.discardUpload)[0];
      sessions.drop(t.dataset.discardUpload);
      if (entry && state.api) state.api.deleteUpload(entry.upload_id).catch(() => {});
      app.announce("Unfinished upload discarded");
      ctx.rerender();
      return;
    }
    const up = pid ? state.uploads.get(pid) : null;
    if (!up) return;
    const action = t.dataset.upload;
    if (action === "pause") up.pause();
    else if (action === "resume") up.start();
    else if (action === "dismiss") {
      state.uploads.delete(pid);
      ctx.rerender();
    } else if (action === "cancel") {
      if (globalThis.confirm && !globalThis.confirm(`Cancel the upload of ${up.state.filename}? The parts sent so far are deleted on the backend.`)) return;
      await up.cancel();
      state.uploads.delete(pid);
      app.announce("Upload cancelled");
      ctx.rerender();
    }
  });
  root.addEventListener("submit", async (e) => {
    const form = e.target;
    if (form.id === `${p}-import`) {
      e.preventDefault();
      const check = parseSource(ui.source);
      if (!check.ok) {
        ui.importError = null;
        const box = root.querySelector(`#${p}-check`);
        if (box) box.innerHTML = String(sourceCheckView(check));
        root.querySelector(`#${p}-source`)?.focus();
        return;
      }
      ui.importing = true;
      ui.importError = null;
      ctx.rerender();
      try {
        const pid = await ctx.ensureProject();
        const r = await state.api.importDataset(pid, { source: check.source, format: ui.format || null, textCol: ui.textCol.trim() || null,
          labelCol: ui.labelCol.trim() || null });
        // The link may carry a token: do not keep it in the page once the backend has it.
        ui.source = "";
        app.announce(`Import started: version ${r.dataset?.version ?? ""} is being profiled`);
        await ctx.onImport(r);
      } catch (err) {
        ui.importError = err;
      } finally {
        ui.importing = false;
        ctx.rerender();
      }
    } else if (form.id === `${p}-upload`) {
      e.preventDefault();
      const problem = uploadProblem(ui.file);
      if (problem) {
        ui.fileError = problem;
        ctx.rerender();
        return;
      }
      try {
        const pid = await ctx.ensureProject();
        startUpload(state, pid, ui.file);
        app.announce(`Uploading ${ui.file.name}`);
      } catch (err) {
        ui.fileError = err.message || String(err);
      }
      ctx.rerender();
    }
  });
  // Live progress: small updates in place, a full render when the phase changes.
  const pid = ctx.projectId();
  const up = pid ? state.uploads?.get(pid) : null;
  if (up) {
    let phase = up.state.phase;
    const done = () => {
      if (up.state.phase === "done" && up.state.result && !up.reported) {
        up.reported = true;
        ctx.onUploadDone(up.state.result);
      }
    };
    unsubscribe = up.subscribe((s) => {
      if (s.phase !== phase) {
        phase = s.phase;
        if (["paused", "failed", "done"].includes(s.phase)) app.announce(`Upload ${PHASES[s.phase][0].toLowerCase()}: ${s.filename}`);
        done();
        ctx.rerender();
        return;
      }
      const bar = root.querySelector(`#${p}-up-bar`);
      if (bar) bar.setAttribute("value", String(Math.min(s.phase === "checking" ? s.checked : s.sent, Math.max(1, s.bytes))));
      const text = root.querySelector(`#${p}-up-text`);
      if (text) text.textContent = progressText(s);
      const retry = root.querySelector(`#${p}-up-retry`);
      if (retry) retry.textContent = retryText(s);
    });
    // Finished while this view was not shown.
    queueMicrotask(done);
  }
  return () => {
    clearTimeout(timer);
    if (unsubscribe) unsubscribe();
  };
}
