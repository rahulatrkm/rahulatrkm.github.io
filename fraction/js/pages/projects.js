// #/projects : the backend's projects, newest first, and a form to create one.

import { html, raw } from "../lib/html.js";
import { fmtInt, DASH } from "../lib/format.js";
import { numParam } from "../router.js";
import { renderPager } from "../lib/table.js";
import { pageHeader, href, backendOnly, signInNeeded, loadingBox, errorBox, statusBadge, roleAtLeast, relTime, notice } from "./common.js";

export const title = "Projects";
export const reloadOnQuery = true;
const PAGE_SIZE = 25;

export async function load(state) {
  if (state.mode !== "backend" || !state.api) return;
  const page = numParam(state.route.query, "page", 1, { min: 1, integer: true });
  state.page.list = await state.api.listProjects({ limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
}

export function projectRow(p) {
  return html`<tr><th scope="row"><a href="${href(["projects", p.id])}">${p.name}</a><span class="sub">${p.id}</span></th>
<td>${statusBadge(p.status)}</td>
<td>${p.dataset ? html`${fmtInt(p.dataset.rows)} rows, ${fmtInt(p.dataset.labels)} labels<span class="sub">${p.dataset.filename}</span>` : DASH}</td>
<td>${p.config ? html`${p.config.model || DASH}<span class="sub">${p.config.method || ""}</span>` : DASH}</td>
<td>${p.last_job ? html`<a href="${href(["jobs", p.last_job.id])}">${p.last_job.status}</a><span class="sub">${relTime(p.last_job.finished_at || p.last_job.created_at)}</span>` : DASH}</td>
<td>${p.created_by || DASH}</td><td>${relTime(p.updated_at)}</td></tr>`;
}

export function render(state) {
  const intro = "Each project holds one dataset, one config and its training jobs.";
  if (state.mode !== "backend") return backendOnly(state, { title: "Projects", intro, what: "Projects keep a labelled dataset, an fraction-ml config and the training jobs that ran on the platform's GPU workers, with their results." });
  if (!state.api) return signInNeeded(state, "Projects");
  const list = state.page.list;
  const canEdit = roleAtLeast(state, "editor");
  const page = numParam(state.route.query, "page", 1, { min: 1, integer: true });
  const total = list?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return String(html`${pageHeader({ title: "Projects", intro, actions: html`<a class="btn primary" href="${href("/onboard")}">Onboard a project (guided)</a>` })}
${state.page.loading ? loadingBox("Loading projects…") : ""}
${state.page.error ? errorBox(state.page.error, { title: "Projects could not be loaded", retry: true }) : ""}
${list ? html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="projects-caption"><table class="data" id="projects-table">
<caption id="projects-caption">Projects, newest first</caption>
<thead><tr><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Dataset</th><th scope="col">Model</th><th scope="col">Last job</th><th scope="col">Created by</th><th scope="col">Updated</th></tr></thead>
<tbody>${list.items.length ? list.items.map(projectRow) : html`<tr><td colspan="7" class="empty">No projects yet.</td></tr>`}</tbody></table></div>
${renderPager({ id: "projects-pager", page, pages, total, start: total ? (page - 1) * PAGE_SIZE + 1 : 0, end: Math.min(total, page * PAGE_SIZE), size: PAGE_SIZE, noun: "projects" })}` : ""}
<section aria-labelledby="new-project-h" class="panel">
<h2 id="new-project-h">New project</h2>
${canEdit ? "" : notice("info", html`<p>Your role is ${state.backend?.me?.role || "viewer"}: creating projects needs the editor role.</p>`)}
<form id="project-create" class="form-grid" novalidate>
<div class="field"><label for="np-name">Name</label><input id="np-name" name="name" required maxlength="80" autocomplete="off"${canEdit ? "" : raw(" disabled")}></div>
<div class="field span-2"><label for="np-task">Task (what to classify)</label><input id="np-task" name="task" maxlength="2000"${canEdit ? "" : raw(" disabled")}></div>
<div class="field span-all"><label for="np-desc">Description</label><textarea id="np-desc" name="description" rows="2" maxlength="2000"${canEdit ? "" : raw(" disabled")}></textarea></div>
<p class="field-error span-all" id="np-error" role="alert"></p>
<div class="actions span-all"><button type="submit" class="btn primary"${canEdit ? "" : raw(" disabled")}>Create project</button></div>
</form></section>`);
}

export function mount(root, state) {
  const app = state.app;
  root.addEventListener("click", (e) => {
    if (e.target.closest?.('[data-action="retry"]')) app.reload();
    const pageBtn = e.target.closest?.("[data-page]");
    if (pageBtn && !pageBtn.disabled) app.setQuery({ page: Number(pageBtn.dataset.page) > 1 ? pageBtn.dataset.page : null });
  });
  const form = root.querySelector("#project-create");
  if (!form) return null;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const name = String(d.get("name") || "").trim();
    const err = root.querySelector("#np-error");
    if (!name) {
      err.textContent = "Enter a name.";
      form.querySelector("#np-name").focus();
      return;
    }
    try {
      const p = await state.api.createProject({ name, task: String(d.get("task") || ""), description: String(d.get("description") || "") });
      app.navigate(["projects", p.id]);
    } catch (ex) {
      err.textContent = `${ex.message}${ex.requestId ? ` (request ${ex.requestId})` : ""}`;
    }
  });
  return null;
}
