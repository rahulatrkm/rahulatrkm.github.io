// #/evidence : "How much quality will we get?" Studies (with a before/after chart), guidance by
// topic, leaderboards (with the public build's redaction notice) and frontier against open models.

import { html, raw, extLink } from "../lib/html.js";
import { fmtNum, fmtScore, fmtParams, fmtInt, DASH, humanize } from "../lib/format.js";
import { distinct, asPercent, GUIDANCE_TOPICS } from "../lib/catalog.js";
import { beforeAfterChart } from "../lib/charts.js";
import { pageHeader, needsBundle, badge, notice, frontierVsOpenView, kv } from "./common.js";

export const title = "Quality evidence";

const SECTIONS = [["studies", "Studies"], ["guidance", "Guidance"], ["leaderboards", "Leaderboards"], ["frontier-open", "Frontier against open models"]];
const OUTCOME_KIND = { beat: "success", matched: "success", mixed: "warning", below: "danger" };

function score(s, v) {
  if (typeof v !== "number") return DASH;
  return v <= 1 && [s.before, s.after, s.frontier_score].filter((x) => typeof x === "number").every((x) => x <= 1) ? fmtScore(v, 3) : fmtNum(v, 1);
}

// What the reader can do about the removed values, by where this copy of the catalogue came from.
function redactionNext(state) {
  if (state.bundleSource === "api") return "This backend serves the public edition of the catalogue.";
  if (state.mode === "backend") return "The backend's live catalogue did not load, so this is the published data.";
  return "Connect your team's backend to see the full data.";
}

function studyCard(s) {
  const delta = typeof s.before === "number" && typeof s.after === "number" ? s.after - s.before : null;
  return html`<article class="card study" aria-labelledby="study-${s.id}">
<h3 id="study-${s.id}">${s.org}: ${s.title || s.task}</h3>
<p class="badges">${s.outcome ? badge(`${humanize(s.outcome)} the comparison`, OUTCOME_KIND[s.outcome] || "neutral") : ""} ${s.task_type ? badge(s.task_type, "info") : ""}
${s.kind ? badge(humanize(s.kind), "neutral") : ""} ${s.published ? html`<span class="meta">${s.published}</span>` : ""}</p>
${kv([
    ["Task", s.task],
    ["Base model", s.base_model ? `${s.base_model}${typeof s.base_params_b === "number" ? ` (${fmtParams(s.base_params_b)})` : ""}` : null],
    ["Method", s.method], ["Training data", s.train_examples], ["Metric", s.metric],
    ["Before → after", typeof s.after === "number" ? html`${score(s, s.before)} → <strong>${score(s, s.after)}</strong>${delta !== null ? html` <span class="meta">(${delta >= 0 ? "+" : ""}${score(s, delta)})</span>` : ""}` : null],
    ["Frontier comparison", s.frontier_model || typeof s.frontier_score === "number" ? `${s.frontier_model || "frontier"}${typeof s.frontier_score === "number" ? `: ${score(s, s.frontier_score)}` : ""}` : null],
    ["Latency", s.latency], ["Cost", s.cost],
  ])}
${s.takeaway ? html`<p class="takeaway"><strong>Takeaway:</strong> ${s.takeaway}</p>` : ""}
${s.notes ? html`<p class="meta">${s.notes}</p>` : ""}
<p>${extLink(s.url, "Read the source")}</p>
</article>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const type = q.type || "";
    const outcome = q.outcome || "";
    const studies = b.studies.filter((s) => (!type || s.task_type === type) && (!outcome || s.outcome === outcome));
    const chartRows = studies.filter((s) => typeof s.after === "number").map((s) => {
      const p = asPercent(s);
      return { label: `${s.org} (${s.task_type || "task"})`, before: p.before, after: p.after, frontier: p.frontier };
    });
    const maxV = Math.max(100, ...chartRows.flatMap((r) => [r.before, r.after, r.frontier].filter((x) => typeof x === "number")));
    const topics = {};
    for (const g of b.guidance) (topics[g.topic || "other"] ||= []).push(g);
    const sel = (id, key, label, value, options) => html`<div class="field"><label for="${id}">${label}</label><select id="${id}" data-q="${key}"><option value="">Any</option>
${options.map(([v, l]) => html`<option value="${v}"${v === value ? raw(" selected") : ""}>${l}</option>`)}</select></div>`;
    return String(html`${pageHeader({ title: "How much quality will we get?", intro: "What published studies found when teams fine-tuned open models on their own data, what the guidance says, and where frontier models still lead." })}
<nav class="section-nav" aria-label="On this page"><ul>${SECTIONS.map(([id, label]) => html`<li><button type="button" class="link" data-scroll="${id}">${label}</button></li>`)}</ul></nav>
<section id="studies" aria-labelledby="studies-h"><h2 id="studies-h" tabindex="-1">Studies</h2>
<form class="filters" id="evidence-form" aria-label="Filter studies">
${sel("ev-type", "type", "Task type", type, distinct(b.studies, (s) => s.task_type).map((x) => [x, x]))}
${sel("ev-outcome", "outcome", "Outcome against the comparison", outcome, distinct(b.studies, (s) => s.outcome).map((x) => [x, humanize(x)]))}
</form>
<p class="meta" role="status">${fmtInt(studies.length)} of ${fmtInt(b.studies.length)} studies. Several are vendor case studies; positive results are published more often than negative ones.</p>
${chartRows.length ? beforeAfterChart({ id: "ev-ba", title: "Before and after fine-tuning", max: Math.ceil(maxV / 10) * 10,
      desc: "For each study with published scores: the score before fine-tuning (hollow), after (filled) and the frontier comparison (diamond). Scores on a 0-1 scale are shown ×100.",
      rows: chartRows, format: (v) => fmtNum(v, 1) }) : ""}
<div class="cards-list">${studies.map(studyCard)}</div>
</section>
<section id="guidance" aria-labelledby="guidance-h"><h2 id="guidance-h" tabindex="-1">Guidance</h2>
${Object.entries(topics).map(([t, items]) => html`<h3>${GUIDANCE_TOPICS[t] || humanize(t)}</h3>
<ul class="guidance">${items.map((g) => html`<li>${g.statement} ${g.source ? extLink(g.source, "source") : ""}</li>`)}</ul>`)}
</section>
<section id="leaderboards" aria-labelledby="lb-h"><h2 id="lb-h" tabindex="-1">Leaderboards</h2>
${b.redacted && b.redacted.length ? notice("info", html`<p>This public build leaves out values whose source does not allow redistribution on a public site:</p>
<ul>${b.redacted.map((r) => html`<li>${r.what}: ${r.why}. ${extLink(r.link, "See the source")}</li>`)}</ul>
<p>${redactionNext(state)}</p>`, { title: "Some values removed" }) : ""}
${b.indexes.length ? b.indexes.map((ix) => html`<h3>${ix.name}</h3>
<p class="meta">${ix.version || ""}${ix.retrieved ? ` · retrieved ${ix.retrieved}` : ""} · ${extLink(ix.url, "leaderboard")}</p>
${ix.notes ? html`<p>${ix.notes}</p>` : ""}
<div class="table-wrap"><table class="data compact"><caption>${ix.name}: ${fmtInt((ix.entries || []).length)} entries</caption>
<thead><tr><th scope="col" class="num">Rank</th><th scope="col">Model</th><th scope="col" class="num">Score</th><th scope="col">Open weights</th></tr></thead>
<tbody>${(ix.entries || []).map((e) => html`<tr><td class="num">${e.rank ?? DASH}</td><th scope="row">${e.model}</th><td class="num">${fmtNum(e.score, 2)}</td><td>${e.open_weights ? "yes" : "no"}</td></tr>`)}</tbody>
</table></div>`) : html`<p>No leaderboard in this build.</p>`}
</section>
<section id="frontier-open" aria-labelledby="fo-h"><h2 id="fo-h" tabindex="-1">Frontier against open models</h2>
${frontierVsOpenView(b, { idPrefix: "ev-fvo" })}
</section>`);
  });
}

export function mount(root, state) {
  const form = root.querySelector("#evidence-form");
  if (form) {
    form.addEventListener("submit", (e) => e.preventDefault());
    form.addEventListener("change", (e) => {
      const k = e.target.dataset.q;
      if (k) state.app.setQuery({ [k]: e.target.value || null });
    });
  }
  const scrollTo = (id) => {
    const h = root.querySelector(`#${id} h2`);
    if (!h) return;
    h.scrollIntoView({ block: "start" });
    h.focus({ preventScroll: true });
  };
  root.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-scroll]");
    if (btn) scrollTo(btn.dataset.scroll);
  });
  const section = state.route.query.section;
  if (section && SECTIONS.some(([id]) => id === section) && state.ui.reason === "route") setTimeout(() => scrollTo(section), 0);
  return null;
}
