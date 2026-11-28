// #/ : what the platform does, headline evidence, KPIs, data freshness and quick actions.

import { html } from "../lib/html.js";
import { extLink } from "../lib/html.js";
import { fmtInt, fmtScore, fmtDateTime, DASH } from "../lib/format.js";
import { headlineStudies, SECTION_LABELS, asPercent } from "../lib/catalog.js";
import { pageHeader, href, kpis, needsBundle, notice, statusBadge, when, errorBox } from "./common.js";

export const title = "Overview";

export async function load(state) {
  if (state.mode !== "backend" || !state.api) return;
  try {
    state.page.summary = await state.api.catalogSummary();
  } catch (e) {
    state.page.summaryError = e;
  }
}

function evidenceCard(s) {
  const p = asPercent(s);
  const f = (v) => (p.scaled ? fmtScore(v / 100, 3) : fmtScore(v, 1));
  return html`<li class="card evidence">
<p class="card-title">${s.org}</p>
<p class="big"><span class="before">${f(p.before)}</span> <span aria-hidden="true">→</span><span class="visually-hidden"> to </span> <span class="after">${f(p.after)}</span></p>
<p class="meta">${s.metric}${s.base_model ? ` · ${s.base_model}` : ""}</p>
${s.cost ? html`<p><strong>Cost:</strong> ${s.cost}</p>` : ""}
${s.latency ? html`<p><strong>Latency:</strong> ${s.latency}</p>` : ""}
<p>${extLink(s.url, "Read the study")}</p>
</li>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const c = b.counts || {};
    const studies = headlineStudies(b, 3);
    const summary = state.page.summary;
    const asOf = Object.entries(b.as_of || {}).filter(([, v]) => v);
    const snapshot = b.snapshot || summary?.snapshot || null;
    const last = summary?.last_refresh || null;
    return String(html`${pageHeader({
      title: "Fraction",
      eyebrow: "Internal ML platform",
      intro: "Fine-tune an open-weight model on your own labelled data into a fast classifier, then benchmark it against frontier APIs on quality, "
        + "latency and cost. This dashboard holds the researched catalogue behind those choices and walks you from a labelled file to a trained, "
        + "benchmarked model.",
      actions: html`<a class="btn primary" href="${href("/cost")}">Estimate cost</a>
<a class="btn" href="${href("/recommend")}">Pick a model</a>
<a class="btn" href="${href("/onboard")}">Onboard a project</a>`,
    })}
<section aria-labelledby="ov-evidence">
<h2 id="ov-evidence">What fine-tuning has delivered</h2>
<p>Before → after scores from published studies in the catalogue (${fmtInt(c.studies ?? b.studies.length)} studies; see
<a href="${href("/evidence")}">Quality evidence</a> for all of them, including where fine-tuning fell short).</p>
${studies.length ? html`<ul class="cards">${studies.map(evidenceCard)}</ul>` : html`<p>No study with before and after scores in this catalogue.</p>`}
</section>
<section aria-labelledby="ov-kpis">
<h2 id="ov-kpis">In the catalogue</h2>
${kpis([
      { value: fmtInt(c.models ?? b.models.length), label: "open-weight models" },
      { value: `${fmtInt(c.gpus ?? b.gpus.length)} / ${fmtInt(c.gpu_prices)}`, label: "GPUs / price rows" },
      { value: fmtInt(c.offerings ?? b.offerings.length), label: "managed fine-tuning offerings" },
      { value: fmtInt(c.frontier ?? b.frontier.length), label: "frontier models" },
      { value: fmtInt(c.studies ?? b.studies.length), label: "studies" },
    ])}
<p class="quick-links"><a href="${href("/models")}">Browse models</a> · <a href="${href("/gpus")}">GPU prices</a> · <a href="${href("/managed")}">Managed fine-tuning</a> ·
<a href="${href("/frontier")}">Frontier models</a></p>
</section>
<section aria-labelledby="ov-fresh">
<h2 id="ov-fresh">Data freshness</h2>
${state.mode === "backend" ? html`<div class="grid-2">
<div>${snapshot ? html`<p><strong>Live snapshot</strong> <code>${snapshot.id}</code> (${snapshot.source}), created ${when(snapshot.created_at)}.</p>`
      : html`<p>The backend has no active snapshot.</p>`}</div>
<div>${last ? html`<p><strong>Last refresh</strong> ${statusBadge(last.status)} ${when(last.finished_at || last.created_at)}
(<a href="${href(["updates", "runs", last.id])}">details</a>)</p>` : html`<p>No data refresh has run yet. <a href="${href("/updates")}">Data updates</a></p>`}</div>
</div>${state.page.summaryError ? errorBox(state.page.summaryError, { title: "The backend summary could not be loaded" }) : ""}`
      : html`<p>Published data, built ${fmtDateTime(b.generated_at)} by fraction-ml ${b.fraction_ml_version}. The weekly refresh workflow updates it through a
reviewed pull request; <a href="${href("/updates")}">how the data stays current</a>.</p>`}
<div class="table-wrap"><table class="data compact"><caption>Date of the data in each catalogue section (as_of)</caption>
<thead><tr><th scope="col">Section</th><th scope="col">As of</th></tr></thead>
<tbody>${asOf.map(([k, v]) => html`<tr><th scope="row">${SECTION_LABELS[k] || k}</th><td>${v || DASH}</td></tr>`)}</tbody></table></div>
${b.issues && (b.issues.errors || b.issues.warnings) ? notice("info", html`<p>The catalogue check reported ${fmtInt(b.issues.errors)} errors and
${fmtInt(b.issues.warnings)} warnings (run <code>fraction-ml catalog validate</code> for details).</p>`) : ""}
${b.public && b.redacted?.length ? html`<p class="meta">This public build leaves out some values whose source does not allow redistribution; see
<a href="${href("/evidence", { section: "leaderboards" })}">Leaderboards</a>.</p>` : ""}
</section>`);
  });
}

// Links only: nothing to wire.
export function mount() {
  return null;
}
