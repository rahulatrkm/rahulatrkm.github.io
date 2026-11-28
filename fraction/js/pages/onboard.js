// #/onboard : the step-by-step onboarding wizard.
//   1 Task   2 Data (profiled in the browser, uploaded to the backend, or a large dataset connected by link or resumable
//   upload and profiled by a worker)   3 Model   4 Cost   5 Config   6 Run
// The wizard keeps its state in memory (state.onboard) for this tab; files and links never go into the URL.

import { html, raw } from "../lib/html.js";
import { fmtBytes, fmtInt, fmtMoney, fmtNum, fmtPair, DASH } from "../lib/format.js";
import { findModel } from "../lib/catalog.js";
import { profileBlob, sniffColumns } from "../lib/profile.js";
import { parseYamlDetailed } from "../lib/yaml.js";
import { generateConfig, checkPlatformConfig, configSummary, frontierEntry, promptTokens, labelledRows, defaultEpochs, guessPositive,
  datasetPath, PROMPT_TEMPLATE, PROVIDERS, ConfigInputError } from "../lib/config.js";
import { versionProfile } from "../lib/datasets.js";
import { uploadProblem } from "../lib/upload.js";
import { pageHeader, href, notice, errorBox, profileView, engineNotice, engineVersionNote, needsBundle, kv, badge, roleAtLeast } from "./common.js";
import { rankedTable } from "./recommend.js";
import { estimateView } from "./cost.js";
import { largeDataPanel, wireLargeData, importStatusView, newLargeData } from "./largedata.js";

export const title = "Onboard a project";

export const STEPS = ["Task", "Data", "Model", "Cost", "Config", "Run"];
const IMPORT_POLL_MS = 2500;
export const INSTALL_COMMANDS = ["git clone https://github.com/rahulatrkm/fraction.git && cd fraction",
  "pip install -e \".[train]\"            # 4-bit QLoRA on NVIDIA GPUs: pip install -e \".[qlora]\""];

export function newWizard() {
  return {
    step: 1, maxStep: 1,
    task: { name: "", policy: "", labels: "" },
    file: null, fileInfo: null, sniff: null, overrides: { text: "", label: "" },
    profiling: false, profile: null, profileError: null, sample: null,
    // "file": a file profiled here or uploaded at once; "large": import by link or resumable upload (backend), profiled by a worker.
    dataWay: "file", large: newLargeData(), imported: null,
    project: null, uploading: false, uploadError: null,
    constraints: { latency: "", gpu: "", vram: "", commercial: false, multilingual: false, method: "" },
    model: "", method: "", epochs: null, prefill: null,
    frontier: { mock: true, ids: [], provider: "openai" },
    gates: {}, positive: "", prompt: "inline", promptTemplate: PROMPT_TEMPLATE,
    yaml: "", yamlEdited: false, yamlKey: "",
    saving: false, saved: null, savedYaml: null, saveError: null, launching: false, launchError: null,
  };
}

export function wizard(state) {
  if (!state.onboard) state.onboard = newWizard();
  const st = state.onboard;
  const q = state.route?.query || {};
  const key = `${q.model || ""}|${q.method || ""}`;
  if (q.model && st.prefill !== key) {
    st.prefill = key;
    st.model = q.model;
    if (["lora", "qlora", "full"].includes(q.method)) st.method = q.method;
  }
  return st;
}

// In backend mode, ?project=<id> continues an existing project (from its page): its dataset is reused.
export async function load(state) {
  const st = wizard(state);
  const pid = state.route.query.project;
  if (state.mode !== "backend" || !state.api || !pid || st.project?.id === pid) return;
  const project = await state.api.getProject(pid);
  st.project = project;
  st.task.name = project.name;
  st.task.policy = project.task || project.description || "";
  try {
    st.profile = await state.api.getDataset(pid);
    st.sample = (await state.api.getDatasetSample(pid, 10))?.items || null;
    st.step = 3;
    st.maxStep = 3;
  } catch (e) {
    if (e.status !== 404) throw e;
    st.step = 2;
    st.maxStep = 2;
    // A large dataset still being profiled (for example after a reload): follow it.
    try {
      const v = ((await state.api.listDatasets(pid))?.items || []).find((x) => x.status === "importing");
      if (v) {
        st.dataWay = "large";
        st.imported = { dataset: v, job: null };
      }
    } catch {
      // a backend without dataset versions (API v1)
    }
  }
}

// The backend project for this wizard, created on first use (the URL keeps it, so a reload continues it).
async function ensureProject(state) {
  const st = state.onboard;
  if (!st.project) {
    st.project = await state.api.createProject({ name: st.task.name.trim().slice(0, 80), task: st.task.policy.slice(0, 2000),
      description: "Created with the onboarding wizard" });
    state.app.setQuery({ project: st.project.id });
  }
  return st.project.id;
}

// Follows a dataset version that a worker profiles (after an import or a resumable upload).
function follow(state, result) {
  const st = state.onboard;
  st.imported = { dataset: result.dataset, job: result.job || null };
  Object.assign(st, { profile: null, sample: null, saved: null, profileError: null, uploadError: null });
}

function labelsWanted(st) {
  return st.task.labels.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
}

function modelId(state, st) {
  const m = findModel(state.bundle, st.model);
  return { entry: m, nameOrPath: m ? m.hf_id || m.id : st.model.trim(), engineKey: m ? m.id : st.model.trim() };
}

function profileBlocked(st) {
  return !st.profile || (st.profile.blocking && st.profile.blocking.length > 0);
}

function stepAllowed(st, n) {
  if (n <= 1) return true;
  if (n === 2) return Boolean(st.task.name.trim());
  if (n === 3) return stepAllowed(st, 2) && !profileBlocked(st);
  if (n >= 4) return stepAllowed(st, 3) && Boolean(st.model.trim());
  return false;
}

function stepsNav(st) {
  return html`<nav class="steps" aria-label="Onboarding steps"><ol>${STEPS.map((name, i) => {
    const n = i + 1;
    const current = n === st.step;
    const reachable = n <= st.maxStep && stepAllowed(st, n);
    return html`<li class="${current ? "current" : n < st.step ? "done" : ""}">${reachable && !current
      ? html`<button type="button" class="link" data-go="${n}">${n}. ${name}</button>`
      : html`<span${current ? raw(' aria-current="step"') : ""}>${n}. ${name}</span>`}</li>`;
  })}</ol></nav>`;
}

function nav(st, { next = true, nextLabel = "Next", nextDisabled = false, back = true } = {}) {
  return html`<div class="actions wizard-nav">${back && st.step > 1 ? html`<button type="button" class="btn" data-go="${st.step - 1}">Back</button>` : ""}
${next ? html`<button type="submit" class="btn primary"${nextDisabled ? raw(" disabled") : ""}>${nextLabel}</button>` : ""}</div>`;
}

// ------------------------------------------------------------------------------------ steps
function renderTask(st) {
  return html`<form id="ob-task" class="panel" novalidate>
<h2>1. What should the model classify?</h2>
<div class="field"><label for="ob-name">Project name</label><input id="ob-name" name="name" required maxlength="80" value="${st.task.name}" autocomplete="off" placeholder="payment-policy">
<p class="hint">Letters, digits and dashes work best; it names the run directories.</p></div>
<div class="field"><label for="ob-policy">What to classify (the policy or task description)</label>
<textarea id="ob-policy" name="policy" rows="6" maxlength="2000" placeholder="A message violates the policy if it asks to pay outside the platform...">${st.task.policy}</textarea>
<p class="hint">It goes into the prompt. Write what each label means, as you would brief a reviewer.</p></div>
<div class="field"><label for="ob-labels">Labels (optional)</label><input id="ob-labels" name="labels" value="${st.task.labels}" placeholder="False, True" autocomplete="off">
<p class="hint">Comma-separated. Leave empty to take them from the data; when given, they must match the labels in your file.</p></div>
<p id="ob-task-error" class="field-error" role="alert"></p>
${nav(st)}
</form>`;
}

function columnOverride(st, columns) {
  const cur = st.profile || st.sniff || {};
  const opts = (sel) => html`<option value="">Detect</option>${columns.map((c) => html`<option value="${c}"${c === sel ? raw(" selected") : ""}>${c}</option>`)}`;
  return html`<fieldset class="panel inline-form" id="ob-cols"><legend>Columns</legend>
<p class="hint">Detected: text <code>${cur.text_col || "?"}</code>, label <code>${cur.label_col || "?"}</code>. Choose other columns if these are wrong.</p>
<div class="field"><label for="ob-text-col">Text column</label><select id="ob-text-col">${opts(st.overrides.text)}</select></div>
<div class="field"><label for="ob-label-col">Label column</label><select id="ob-label-col">${opts(st.overrides.label)}</select></div>
<button type="button" class="btn" id="ob-cols-apply">${"Profile again with these columns"}</button>
</fieldset>`;
}

function renderData(st, state) {
  const backend = state.mode === "backend";
  const columns = st.profile?.columns || st.sniff?.columns || [];
  const wanted = labelsWanted(st);
  const have = (st.profile?.labels || []).map((l) => String(l.label));
  const mismatch = wanted.length && st.profile ? wanted.filter((l) => !have.includes(l)).concat(have.filter((l) => !wanted.includes(l))) : [];
  const large = st.dataWay === "large";
  const maxMb = backend ? state.backend?.capabilities?.max_upload_mb || null : null;
  const tooBig = Boolean(!large && st.fileInfo && maxMb && st.fileInfo.size > maxMb * 1024 * 1024);
  // The large-dataset forms are siblings of the step's own form (forms cannot nest).
  return html`<div class="panel" id="ob-data-step">
<h2>2. Your labelled data</h2>
${backend ? notice("info", html`<p>A file is uploaded to your backend at <strong>${state.api?.origin || "the backend"}</strong> (<code>PUT /projects/{id}/dataset</code>,
or in resumable parts) and nowhere else; for a link, only the link goes there and the backend's workers read the data. The backend profiles the data and
keeps it for the training job.</p>`, { title: "Where your data goes" })
    : notice("success", html`<p>Your file is read and profiled in this browser. Nothing leaves your browser: no upload, no analytics.</p>`, { title: "Private: stays on this computer" })}
<fieldset class="choice" id="ob-way"><legend>How to bring the data</legend>
<label class="check"><input type="radio" name="ob-way" value="file"${large ? "" : raw(" checked")}> A file from this computer${backend
    ? `, uploaded in one go${maxMb ? ` (up to ${maxMb} MB)` : ""}` : ", profiled in this browser"}</label>
<label class="check"><input type="radio" name="ob-way" value="large"${large ? raw(" checked") : ""}> Connect a large dataset: import it by link
(https://, hf://, path:) or send a file of any size in resumable parts</label>
</fieldset>
${large ? html`${largeDataPanel(state, st.large, { idPrefix: "ob-large", pid: st.project?.id || null, canEdit: roleAtLeast(state, "editor"), heading: 3 })}
${st.imported ? importStatusView(st.imported.dataset, st.imported.job) : ""}` : html`<div class="field"><label for="ob-file">Data file (CSV, TSV, JSONL or JSON)</label>
<input id="ob-file" type="file" accept=".csv,.tsv,.jsonl,.ndjson,.json,text/csv,text/tab-separated-values,application/json,application/x-ndjson">
<p class="hint">One row per example with a text column and a label column. Large files are read in chunks; the first 200,000 rows are profiled.</p></div>
${st.fileInfo ? html`<p>Selected: <strong>${st.fileInfo.name}</strong> (${fmtBytes(st.fileInfo.size)})</p>` : ""}
${tooBig ? notice("warning", html`<p>This file is larger than the backend takes in one upload (${maxMb} MB). Send it in resumable parts instead: the
backend's workers profile it.</p><p><button type="button" class="btn primary" id="ob-to-resumable">Send it as a resumable upload</button></p>`,
    { title: "Too big for one upload" }) : ""}
<p id="ob-progress" class="progress-text" role="status">${st.profiling ? "Reading the file…" : st.uploading ? "Uploading to the backend…" : ""}</p>
${columns.length && !tooBig ? columnOverride(st, columns) : ""}
${backend && st.file && !st.uploading && !tooBig ? html`<p><button type="button" class="btn primary" id="ob-upload">${st.profile ? "Upload again" : "Upload and profile"}</button>
${st.project ? html` <span class="meta">to project <a href="${href(["projects", st.project.id])}">${st.project.name}</a></span>` : ""}</p>` : ""}`}
${st.profileError ? errorBox(st.profileError, { title: "The file could not be read" }) : ""}
${st.uploadError ? errorBox(st.uploadError, { title: "The upload was not accepted" }) : ""}
${mismatch.length ? notice("warning", html`<p>The labels you listed do not match the data: ${mismatch.join(", ")}. The config will use the labels in the data; change the list in step 1 to match.</p>`) : ""}
${st.profile ? profileView(st.profile, { idPrefix: "ob-profile", sample: st.sample }) : ""}
<form id="ob-data" novalidate>${nav(st, { nextDisabled: profileBlocked(st) })}</form>
</div>`;
}

function renderModel(st, state) {
  const b = state.bundle;
  const c = st.constraints;
  const engineMsg = engineNotice(state);
  const rows = labelledRows(st.profile);
  const tokens = promptTokens(st.profile, st.task.policy);
  let rec = null;
  let recError = null;
  if (!engineMsg) {
    const params = { latencyMs: Number(c.latency) || null, gpu: c.gpu || null, vramGb: c.gpu ? null : Number(c.vram) || null, commercialOnly: c.commercial,
      multilingual: c.multilingual, examples: rows || null, avgTokens: tokens, method: c.method || null, includeUnavailable: false };
    const key = JSON.stringify(params);
    if (st.recKey !== key) {
      try {
        st.rec = state.engine.recommend(state.catalog, params);
        st.recError = null;
      } catch (e) {
        st.rec = null;
        st.recError = e;
      }
      st.recKey = key;
    }
    rec = st.rec;
    recError = st.recError;
  }
  if (rec && !st.model && rec.ranked.length) {
    st.model = rec.ranked[0].id;
    st.method = st.method || rec.ranked[0].method;
  }
  const chosen = findModel(b, st.model);
  const opt = (v, l, cur) => html`<option value="${v}"${String(v) === String(cur ?? "") ? raw(" selected") : ""}>${l}</option>`;
  return html`<form id="ob-model" class="panel" novalidate>
<h2>3. Choose a model</h2>
<p>Ranked for ${fmtInt(rows)} labelled examples and about ${fmtInt(tokens)} prompt tokens each (text, policy and the template).</p>
<fieldset class="form-grid" id="ob-constraints"><legend>Constraints</legend>
<div class="field"><label for="ob-latency">Latency target (ms)</label><input id="ob-latency" type="number" min="1" value="${c.latency}" placeholder="no limit" data-c="latency"></div>
<div class="field"><label for="ob-gpu">GPU</label><select id="ob-gpu" data-c="gpu">${opt("", "Any, or memory", c.gpu)}${b.gpus.map((g) => opt(g.id, g.name, c.gpu))}</select></div>
<div class="field"><label for="ob-vram">GPU memory (GB)</label><input id="ob-vram" type="number" min="1" value="${c.vram}" placeholder="not limited" data-c="vram"></div>
<div class="field"><label for="ob-cmethod">Method</label><select id="ob-cmethod" data-c="method">${opt("", "LoRA, else QLoRA", c.method)}${opt("lora", "LoRA", c.method)}${opt("qlora", "QLoRA", c.method)}${opt("full", "Full", c.method)}</select></div>
<div class="field"><span class="label-like">Licence and languages</span>
<label class="check"><input type="checkbox" data-c="commercial"${c.commercial ? raw(" checked") : ""}> Commercial use only</label>
<label class="check"><input type="checkbox" data-c="multilingual"${c.multilingual ? raw(" checked") : ""}> Multilingual</label></div>
</fieldset>
${engineMsg || engineVersionNote(state)}
${recError ? notice("warning", html`<p>${recError.message || String(recError)}</p>`, { title: "No recommendation" }) : ""}
${rec && rec.ranked.length ? rankedTable(b, rec, { limit: 10, choose: "ob-pick", chosen: st.model, idPrefix: "ob-rec" }) : ""}
${rec && !rec.ranked.length ? notice("warning", html`<p>No catalogue model passes these constraints; relax them or enter a model below.</p>`) : ""}
<div class="form-grid">
<div class="field span-2"><label for="ob-model-id">Model (catalogue id or Hugging Face id)</label>
<input id="ob-model-id" list="ob-models" value="${st.model}" autocomplete="off" placeholder="Qwen/Qwen3.5-4B">
<datalist id="ob-models">${b.models.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</datalist></div>
<div class="field"><label for="ob-method">Training method</label><select id="ob-method">${opt("lora", "LoRA", st.method || "lora")}${opt("qlora", "QLoRA (4-bit, NVIDIA)", st.method)}${opt("full", "Full fine-tuning", st.method)}</select></div>
</div>
${st.model ? html`<p>Chosen: <strong>${chosen ? chosen.name : st.model}</strong>${chosen ? html` <span class="meta">(${chosen.hf_id || chosen.id})</span>` : html` <span class="meta">(not in the catalogue: used as a Hugging Face id)</span>`}
${chosen && chosen.commercial_use && chosen.commercial_use !== "yes" ? badge(chosen.commercial_use === "no" ? "non-commercial licence" : "licence restricted", "warning") : ""}
${chosen?.finetune_caveat ? html`<span class="meta"> Caveat: ${chosen.finetune_caveat}</span>` : ""}</p>` : ""}
${nav(st, { nextDisabled: !st.model.trim() })}
</form>`;
}

function renderCost(st, state) {
  const rows = labelledRows(st.profile);
  const epochs = st.epochs || defaultEpochs(rows);
  const engineMsg = engineNotice(state);
  const { engineKey } = modelId(state, st);
  let body = "";
  if (!engineMsg) {
    const params = { model: engineKey, examples: Math.max(1, rows), avgTokens: Math.max(1, promptTokens(st.profile, st.task.policy)), epochs,
      method: st.method || "lora", gpu: st.constraints.gpu || null, withServing: true };
    const key = JSON.stringify(params);
    if (st.costKey !== key) {
      try {
        st.cost = { estimate: state.engine.estimateTraining(state.catalog, params) };
      } catch (e) {
        st.cost = { error: e };
      }
      st.costKey = key;
    }
    const e = st.cost.estimate;
    body = st.cost.error ? notice("warning", html`<p>${st.cost.error.message || String(st.cost.error)}</p><p>You can still continue: the estimate is only a guide.</p>`,
      { title: "No estimate for this model" })
      : html`${estimateView(e, { compact: true, idPrefix: "ob-est" })}
${e.serving && (e.serving.frontier || []).length ? html`<p>Serving: ${fmtPair(e.serving.cost_per_1m_requests, fmtMoney)} per million requests on ${e.serving.gpu_name};
${e.serving.frontier.slice(0, 3).map((f, i) => html`${i ? "; " : ""}${f.model} costs ${fmtMoney(f.api_cost_per_1m_requests)} (break-even ${fmtNum(f.break_even_rpm, 0)} requests/minute)`)}.</p>` : ""}
<p><a href="${href("/cost", { model: engineKey, examples: rows, tokens: params.avgTokens, epochs, method: params.method, gpu: params.gpu })}">Open the full estimate</a></p>`;
  }
  return html`<form id="ob-cost" class="panel" novalidate>
<h2>4. What training will cost</h2>
<div class="field narrow"><label for="ob-epochs">Epochs</label><input id="ob-epochs" type="number" min="1" max="20" step="1" value="${epochs}">
<p class="hint">fraction-ml init uses 3 epochs under 2,000 examples, 2 under 20,000, else 1.</p></div>
${engineMsg || engineVersionNote(state)}
${body}
${nav(st)}
</form>`;
}

function configInputs(st, state) {
  const labels = (st.profile?.labels || []).map((l) => String(l.label));
  const wanted = labelsWanted(st);
  const useLabels = wanted.length && wanted.every((l) => labels.includes(l)) && labels.every((l) => wanted.includes(l)) ? wanted : labels;
  const frontier = [];
  if (st.frontier.mock) frontier.push({ type: "mock", name: "frontier-mock" });
  for (const id of st.frontier.ids) {
    const f = state.bundle.frontier.find((x) => x.id === id);
    if (f) frontier.push(frontierEntry(f, st.frontier.provider));
  }
  const gates = {};
  for (const [k, v] of Object.entries(st.gates)) if (v !== "" && v !== null && Number.isFinite(Number(v))) gates[k] = Number(v);
  const { nameOrPath } = modelId(state, st);
  return { name: st.task.name, policy: st.task.policy, profile: st.profile, labels: useLabels, positiveLabel: st.positive || null, model: nameOrPath,
    method: st.method || "lora", epochs: st.epochs || undefined, frontier, gates, prompt: st.prompt, promptTemplate: st.promptTemplate };
}

// Regenerates the YAML from the choices unless the user has edited it.
export function ensureYaml(st, state) {
  let inputs;
  try {
    inputs = configInputs(st, state);
  } catch (e) {
    return e;
  }
  const key = JSON.stringify({ ...inputs, profile: st.profile ? [st.profile.filename, st.profile.rows, st.profile.text_col, st.profile.label_col] : null });
  if (!st.yamlEdited && (st.yamlKey !== key || !st.yaml)) {
    try {
      st.yaml = generateConfig(inputs);
      st.yamlKey = key;
      st.genError = null;
    } catch (e) {
      st.genError = e;
    }
  }
  return st.genError || null;
}

export function checksView(yamlText, serverError = null) {
  const res = checkPlatformConfig(yamlText);
  let warnings = res.warnings;
  const items = [...res.details];
  if (serverError && Array.isArray(serverError.details)) {
    let lines = null;
    try {
      lines = parseYamlDetailed(yamlText).lines;
    } catch {
      lines = null;
    }
    for (const d of serverError.details) {
      if (!items.some((x) => x.field === d.field && x.message === d.message)) items.push({ ...d, line: lines ? lines.get(d.field) || null : null, server: true });
    }
  }
  if (!items.length && !warnings.length) return html`<p class="ok-text">${badge("ok", "success")} The YAML parses and passes the platform's config checks.</p>`;
  warnings = warnings || [];
  return html`${items.length ? html`<ul class="field-errors">${items.map((d) => html`<li><code>${d.field}</code>: ${d.message}
${d.line ? html` <button type="button" class="link" data-line="${d.line}">line ${d.line}</button>` : ""}${d.server ? html` <span class="meta">(from the backend)</span>` : ""}</li>`)}</ul>` : ""}
${warnings.length ? html`<ul class="warnings">${warnings.map((w) => html`<li>${w}</li>`)}</ul>` : ""}`;
}

function renderConfig(st, state) {
  const genError = ensureYaml(st, state);
  const labels = (st.profile?.labels || []).map((l) => String(l.label)).sort();
  const binary = labels.length === 2;
  const positive = st.positive || (binary ? guessPositive(labels) : "");
  const frontier = [...state.bundle.frontier].sort((a, b) => (a.price_usd_per_mtok?.input ?? 1e9) - (b.price_usd_per_mtok?.input ?? 1e9));
  const envs = new Set();
  if (st.frontier.ids.length) {
    const p = PROVIDERS[st.frontier.provider];
    envs.add(p.api_key_env);
    if (p.base_url_env) envs.add(p.base_url_env);
  }
  const gate = (k, label, ph, step = "0.01") => html`<div class="field"><label for="ob-gate-${k}">${label}</label>
<input id="ob-gate-${k}" type="number" min="0" step="${step}" value="${st.gates[k] ?? ""}" placeholder="${ph}" data-gate="${k}"></div>`;
  return html`<div class="panel" id="ob-config">
<h2>5. The fraction-ml config</h2>
<form id="ob-config-form" class="form-grid" novalidate>
${binary ? html`<div class="field"><label for="ob-positive">Positive label (its probability is the score)</label><select id="ob-positive" data-k="positive">
${labels.map((l) => html`<option value="${l}"${l === positive ? raw(" selected") : ""}>${l}</option>`)}</select></div>` : ""}
<fieldset class="field span-2"><legend>Prompt template</legend>
<label class="check"><input type="radio" name="ob-prompt" value="inline" data-k="prompt"${st.prompt !== "default" ? raw(" checked") : ""}> Inline (edit below)</label>
<label class="check"><input type="radio" name="ob-prompt" value="default" data-k="prompt"${st.prompt === "default" ? raw(" checked") : ""}> fraction-ml's built-in prompt</label></fieldset>
${st.prompt !== "default" ? html`<div class="field span-all"><label for="ob-template">Template (Jinja2: {{ policy }}, {{ text }}, {{ labels_str }})</label>
<textarea id="ob-template" rows="8" class="code" spellcheck="false" data-k="promptTemplate">${st.promptTemplate}</textarea></div>` : ""}
<fieldset class="field span-all frontier-pick"><legend>Compare against</legend>
<label class="check"><input type="checkbox" data-k="mock"${st.frontier.mock ? raw(" checked") : ""}> Simulated frontier model (mock): a dry run of the report, no keys needed</label>
<div class="field"><label for="ob-provider">Call frontier models through</label><select id="ob-provider" data-k="provider">
${Object.entries(PROVIDERS).map(([k, p]) => html`<option value="${k}"${k === st.frontier.provider ? raw(" selected") : ""}>${p.label}</option>`)}</select></div>
<div class="check-columns">${frontier.map((f) => html`<label class="check"><input type="checkbox" data-frontier="${f.id}"${st.frontier.ids.includes(f.id) ? raw(" checked") : ""}> ${f.name}
<span class="meta">${f.vendor}, $${fmtNum(f.price_usd_per_mtok?.input, 3)} / $${fmtNum(f.price_usd_per_mtok?.output, 3)} per M tokens</span></label>`)}</div>
${envs.size ? html`<p class="hint">The worker (or your machine) needs ${[...envs].join(" and ")} set. Set each entry's <code>model</code> to the API model or Azure deployment name.</p>` : ""}
</fieldset>
<fieldset class="field span-all"><legend>Quality gate (empty = not checked)</legend><div class="form-grid">
${binary ? gate("min_max_f1", "Minimum max F1 (0-1)", "e.g. 0.85") : gate("min_macro_f1", "Minimum macro F1 (0-1)", "e.g. 0.8")}
${gate("min_pr_auc", "Minimum PR-AUC (0-1)", "e.g. 0.9")}
${gate("max_p99_ms", "Maximum p99 latency (ms)", "e.g. 200", "1")}
${gate("max_cost_per_1m", "Maximum $ per 1M requests", "e.g. 50", "0.01")}
</div></fieldset>
</form>
${genError ? notice(genError instanceof ConfigInputError ? "warning" : "error", html`<p>${genError.message}</p>`, { title: "The config could not be generated" }) : ""}
<div class="field"><label for="ob-yaml">config.yaml (you can edit it)</label>
<textarea id="ob-yaml" class="code yaml" rows="28" spellcheck="false" autocapitalize="off" autocomplete="off">${st.yaml}</textarea></div>
${st.yamlEdited ? html`<p class="meta">You edited the YAML, so the choices above no longer change it. <button type="button" class="btn small" id="ob-regenerate">Regenerate from the choices</button></p>` : ""}
<div id="ob-yaml-checks" aria-live="polite">${checksView(st.yaml, st.saveError)}</div>
<form id="ob-config-nav" novalidate>${nav(st)}</form>
</div>`;
}

function renderRun(st, state) {
  ensureYaml(st, state);
  const summary = (() => {
    try {
      return configSummary(parseYamlDetailed(st.yaml).value);
    } catch {
      return null;
    }
  })();
  const checks = checkPlatformConfig(st.yaml);
  const filePath = datasetPath(st.profile?.filename, st.profile?.format);
  const envs = new Set();
  try {
    for (const m of parseYamlDetailed(st.yaml).value?.benchmark?.models || []) {
      if (m && m.type === "openai" && m.enabled !== false) {
        if (m.api_key_env) envs.add(m.api_key_env);
        if (m.base_url_env) envs.add(m.base_url_env);
      }
    }
  } catch {
    // the checks above report the YAML error
  }
  const commands = [...INSTALL_COMMANDS, `mkdir -p data && cp /path/to/${st.profile?.filename || "your-data.csv"} ${filePath}`,
    ...[...envs].map((e) => `export ${e}=...                 # needed by the frontier entries`),
    "fraction-ml config validate -c config.yaml", "fraction-ml doctor --for train -c config.yaml", "fraction-ml run -c config.yaml"].join("\n");
  const summaryView = summary ? kv([["Project", summary.project], ["Model", summary.model], ["Method", summary.method], ["Labels", summary.labels.join(", ")],
    ["Positive label", summary.positive_label], ["Epochs", summary.epochs], ["Compared against", summary.frontier.join(", ") || "nothing (benchmark skipped)"]]) : "";
  if (state.mode !== "backend") {
    return html`<div class="panel" id="ob-run">
<h2>6. Run it</h2>
${summaryView}
${checks.details.length ? notice("warning", html`<p>The config has ${checks.details.length} problem(s); see step 5.</p>`) : ""}
<p><button type="button" class="btn primary" id="ob-download">Download config.yaml</button></p>
<p>Then, on a machine with a GPU (or a CPU for small models), from the folder where you saved <code>config.yaml</code>:</p>
<div class="code-block"><pre class="code" id="ob-commands">${commands}</pre><button type="button" class="btn small" data-copy="ob-commands">Copy commands</button></div>
<p class="meta">Paths in the config are relative to the folder you run fraction-ml from. <code>fraction-ml run</code> prepares the data, trains baselines and the
fine-tune, evaluates, benchmarks, writes the model card, checks the gate and writes <code>runs/&lt;project&gt;/REPORT.md</code>.</p>
<p class="meta">Or connect a backend in <a href="${href("/settings", { next: "/onboard" })}">Settings</a> to run it on the platform's GPU workers.</p>
${nav(st, { next: false })}
</div>`;
  }
  const savedCurrent = st.saved && st.savedYaml === st.yaml;
  return html`<div class="panel" id="ob-run">
<h2>6. Run it on the platform</h2>
${st.project ? html`<p>Project <a href="${href(["projects", st.project.id])}">${st.project.name}</a> (<code>${st.project.id}</code>).</p>` : notice("warning", html`<p>Upload the data in step 2 first: it creates the project.</p>`)}
${summaryView}
<p><button type="button" class="btn${savedCurrent ? "" : " primary"}" id="ob-save"${!st.project || st.saving ? raw(" disabled") : ""}>${st.saving ? "Saving…" : savedCurrent ? "Saved" : "Save the config"}</button>
<span class="meta">Saves with <code>PUT /projects/{id}/config</code>; the backend checks it.</span></p>
${st.saveError ? html`${errorBox(st.saveError, { title: "The backend did not accept the config" })}<p><button type="button" class="btn small" data-go="5">Fix it in step 5</button></p>` : ""}
${savedCurrent && st.saved.warnings?.length ? notice("warning", html`<ul>${st.saved.warnings.map((w) => html`<li>${w}</li>`)}</ul>`, { title: "Saved with warnings" }) : ""}
<p><button type="button" class="btn primary" id="ob-launch"${!savedCurrent || st.launching ? raw(" disabled") : ""}>${st.launching ? "Launching…" : "Launch the training job"}</button>
<span class="meta">Runs every stage: prepare, baseline, train, eval, benchmark, card, gate, report.</span></p>
${st.launchError ? errorBox(st.launchError, { title: "The job could not be launched" }) : ""}
${nav(st, { next: false })}
</div>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const st = wizard(state);
    if (state.page.loading) return String(html`${pageHeader({ title: "Onboard a project" })}<p class="loading" role="status">Loading the project…</p>`);
    const steps = [renderTask, renderData, renderModel, renderCost, renderConfig, renderRun];
    return String(html`${pageHeader({ title: "Onboard a project", intro: state.mode === "backend"
      ? "From a labelled file to a training job on the platform: describe the task, upload the data, pick a model, check the cost, review the config and launch."
      : "From a labelled file to a ready-to-run fraction-ml config: describe the task, profile the data in your browser, pick a model, check the cost and download the config." })}
${state.page.error ? errorBox(state.page.error, { title: "The project could not be loaded" }) : ""}
${stepsNav(st)}
<div id="ob-step">${steps[st.step - 1](st, state)}</div>
<p class="meta wizard-reset"><button type="button" class="link" id="ob-reset">Start over</button></p>`);
  });
}

// ------------------------------------------------------------------------------------ events
function go(state, n) {
  const st = state.onboard;
  if (n < 1 || n > STEPS.length || !stepAllowed(st, n)) return;
  st.step = n;
  st.maxStep = Math.max(st.maxStep, n);
  state.app.rerender({ focus: "#ob-step h2" });
}

async function profileLocally(state, root) {
  const st = state.onboard;
  st.profiling = true;
  st.profileError = null;
  st.profile = null;
  state.app.rerender();
  try {
    st.profile = await profileBlob(st.file, { filename: st.fileInfo.name, textCol: st.overrides.text || null, labelCol: st.overrides.label || null,
      onProgress: ({ bytes, total, rows }) => {
        const el = root.ownerDocument.getElementById("ob-progress");
        if (el) el.textContent = `Reading the file: ${Math.round((bytes / Math.max(1, total)) * 100)}%, ${fmtInt(rows)} rows`;
      } });
    st.sample = null;
    state.app.announce(`Profile ready: ${fmtInt(st.profile.rows)} rows, ${st.profile.labels.length} labels`);
  } catch (e) {
    st.profileError = e;
  } finally {
    st.profiling = false;
    state.app.rerender();
  }
}

async function upload(state) {
  const st = state.onboard;
  const api = state.api;
  st.uploading = true;
  st.uploadError = null;
  st.imported = null;
  state.app.rerender();
  try {
    // Reloading the page continues this project (load() reads ?project=).
    await ensureProject(state);
    st.profile = await api.uploadDataset(st.project.id, st.file, { filename: st.fileInfo.name, textCol: st.overrides.text || null,
      labelCol: st.overrides.label || null });
    try {
      st.sample = (await api.getDatasetSample(st.project.id, 10))?.items || null;
    } catch {
      st.sample = null;
    }
    st.saved = null;
    state.app.announce(`Uploaded: ${fmtInt(st.profile.rows)} rows`);
  } catch (e) {
    st.uploadError = e;
  } finally {
    st.uploading = false;
    state.app.rerender();
  }
}

function jumpToLine(textarea, line) {
  const lines = textarea.value.split("\n");
  let pos = 0;
  for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i].length + 1;
  textarea.focus();
  textarea.setSelectionRange(pos, pos + (lines[line - 1] || "").length);
  const lh = textarea.scrollHeight / Math.max(1, lines.length);
  textarea.scrollTop = Math.max(0, (line - 4) * lh);
}

// While a worker profiles the version the wizard follows: check it, then show its profile.
function followImport(state, isStopped) {
  const st = state.onboard;
  const app = state.app;
  let timer = null;
  const tick = async () => {
    try {
      const v = ((await state.api.listDatasets(st.project.id))?.items || []).find((x) => x.id === st.imported?.dataset?.id);
      if (isStopped() || !st.imported) return;
      if (v && v.status !== "importing") {
        st.imported.dataset = v;
        if (v.status === "ready") {
          st.profile = versionProfile(v);
          st.sample = (await state.api.getDatasetSample(st.project.id, 10).catch(() => null))?.items || null;
          app.announce(`Profile ready: ${fmtInt(v.rows)} rows, ${(v.profile?.labels || []).length} labels`);
        } else app.announce("The dataset could not be profiled");
        if (!isStopped()) app.rerender();
        return;
      }
    } catch {
      // try again
    }
    if (!isStopped()) timer = setTimeout(tick, IMPORT_POLL_MS);
  };
  timer = setTimeout(tick, IMPORT_POLL_MS);
  return () => clearTimeout(timer);
}

export function mount(root, state) {
  const st = state.onboard;
  if (!st) return null;
  const app = state.app;
  let timer = null;
  let stopped = false;
  const cleanups = [];
  if (st.step === 2 && st.dataWay === "large" && state.mode === "backend" && state.api) {
    cleanups.push(wireLargeData(root, state, { idPrefix: "ob-large", ui: st.large, projectId: () => st.project?.id || null,
      ensureProject: () => ensureProject(state), onImport: (r) => follow(state, r), onUploadDone: (r) => {
        follow(state, r);
        app.rerender();
      }, rerender: (o) => app.rerender(o) }));
  }
  if (st.step === 2 && st.imported?.dataset?.status === "importing" && st.project && state.api) cleanups.push(followImport(state, () => stopped));
  root.addEventListener("click", async (e) => {
    const t = e.target.closest?.("button, [data-go], [data-line], [data-copy]");
    if (!t || !root.contains(t)) return;
    if (t.dataset.go) return go(state, Number(t.dataset.go));
    if (t.dataset.line) return jumpToLine(root.querySelector("#ob-yaml"), Number(t.dataset.line));
    if (t.dataset.copy) return app.copy(root.querySelector(`#${t.dataset.copy}`)?.textContent || "");
    if (t.id === "ob-reset") {
      if (!globalThis.confirm || globalThis.confirm("Start over? The wizard's choices and the profile are cleared.")) {
        state.onboard = newWizard();
        app.navigate("/onboard");
        app.rerender({ focus: "h1" });
      }
      return;
    }
    if (t.id === "ob-cols-apply") {
      st.overrides.text = root.querySelector("#ob-text-col")?.value || "";
      st.overrides.label = root.querySelector("#ob-label-col")?.value || "";
      if (!st.file) return;
      if (state.mode === "backend") return upload(state);
      return profileLocally(state, root);
    }
    if (t.id === "ob-upload") return upload(state);
    if (t.id === "ob-to-resumable") {
      st.dataWay = "large";
      Object.assign(st.large, { mode: "upload", file: st.file, fileError: uploadProblem(st.file) });
      app.rerender({ focus: "#ob-large-upload button[type=submit]" });
      return;
    }
    if (t.id === "ob-regenerate") {
      st.yamlEdited = false;
      st.yamlKey = "";
      return app.rerender();
    }
    if (t.id === "ob-download") return app.download("config.yaml", new Blob([st.yaml], { type: "text/yaml;charset=utf-8" }));
    if (t.id === "ob-save") {
      st.saving = true;
      st.saveError = null;
      app.rerender();
      try {
        st.saved = await state.api.saveConfig(st.project.id, st.yaml);
        st.savedYaml = st.yaml;
        app.announce("Config saved");
      } catch (err) {
        st.saveError = err;
        st.saved = null;
      } finally {
        st.saving = false;
        app.rerender();
      }
      return;
    }
    if (t.id === "ob-launch") {
      st.launching = true;
      st.launchError = null;
      app.rerender();
      try {
        const job = await state.api.createJob(st.project.id, {});
        st.launching = false;
        app.navigate(["jobs", job.id]);
      } catch (err) {
        st.launchError = err;
        st.launching = false;
        app.rerender();
      }
    }
  });
  root.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.id === "ob-task") {
      const name = form.querySelector("#ob-name").value.trim();
      st.task.name = name;
      st.task.policy = form.querySelector("#ob-policy").value;
      st.task.labels = form.querySelector("#ob-labels").value;
      if (!name) {
        root.querySelector("#ob-task-error").textContent = "Enter a project name.";
        form.querySelector("#ob-name").focus();
        return;
      }
      if (st.project && state.mode === "backend" && (st.project.name !== name || st.project.task !== st.task.policy)) {
        state.api.updateProject(st.project.id, { name, task: st.task.policy.slice(0, 2000) }).then((p) => { st.project = p; }).catch(() => {});
      }
      go(state, 2);
      return;
    }
    if (form.id === "ob-data") return go(state, 3);
    if (form.id === "ob-model") {
      const typed = form.querySelector("#ob-model-id").value.trim();
      if (typed) st.model = typed;
      st.method = form.querySelector("#ob-method").value;
      if (st.model) go(state, 4);
      return;
    }
    if (form.id === "ob-cost") {
      st.epochs = Number(form.querySelector("#ob-epochs").value) || null;
      return go(state, 5);
    }
    if (form.id === "ob-config-nav") go(state, 6);
  });
  root.addEventListener("change", async (e) => {
    const t = e.target;
    if (t.name === "ob-way") {
      st.dataWay = t.value === "large" ? "large" : "file";
      app.rerender({ focus: 'input[name="ob-way"]:checked' });
      return;
    }
    if (t.id === "ob-file") {
      const file = t.files && t.files[0];
      if (!file) return;
      st.file = file;
      st.fileInfo = { name: file.name, size: file.size, type: file.type };
      st.profile = null;
      st.uploadError = null;
      st.profileError = null;
      st.overrides = { text: "", label: "" };
      st.saved = null;
      if (state.mode === "backend") {
        try {
          st.sniff = await sniffColumns(file, { filename: file.name });
        } catch (err) {
          st.sniff = null;
          st.profileError = err;
        }
        app.rerender();
        return;
      }
      profileLocally(state, root);
      return;
    }
    if (t.dataset.c) {
      st.constraints[t.dataset.c] = t.type === "checkbox" ? t.checked : t.value;
      if (t.dataset.c === "method" && t.value) st.method = t.value;
      app.rerender();
      return;
    }
    if (t.name === "ob-pick") {
      st.model = t.value;
      st.method = t.dataset.method || st.method;
      app.rerender();
      return;
    }
    if (t.id === "ob-epochs") {
      st.epochs = Number(t.value) || null;
      app.rerender();
      return;
    }
    if (t.dataset.k || t.dataset.frontier || t.dataset.gate) {
      if (t.dataset.frontier) {
        const id = t.dataset.frontier;
        st.frontier.ids = t.checked ? [...new Set([...st.frontier.ids, id])] : st.frontier.ids.filter((x) => x !== id);
      } else if (t.dataset.gate) st.gates[t.dataset.gate] = t.value;
      else if (t.dataset.k === "mock") st.frontier.mock = t.checked;
      else if (t.dataset.k === "provider") st.frontier.provider = t.value;
      else if (t.dataset.k === "prompt") st.prompt = t.value;
      else if (t.dataset.k === "positive") st.positive = t.value;
      else if (t.dataset.k === "promptTemplate") st.promptTemplate = t.value;
      app.rerender();
    }
  });
  root.addEventListener("input", (e) => {
    if (e.target.id !== "ob-yaml") return;
    st.yaml = e.target.value;
    st.yamlEdited = true;
    st.saved = null;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const box = root.querySelector("#ob-yaml-checks");
      if (box) box.innerHTML = String(checksView(st.yaml, null));
    }, 300);
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const c of cleanups) c?.();
  };
}
