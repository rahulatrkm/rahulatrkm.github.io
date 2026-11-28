// #/settings : connect a backend (URL and API key, tested with /me and /capabilities), disconnect,
// remember on this device or this tab only, theme, and about (data build, engine version).

import { html, raw } from "../lib/html.js";
import { fmtDateTime, fmtInt, DASH } from "../lib/format.js";
import { explainConnectError } from "../api.js";
import { pageHeader, href, notice, kv, badge, errorBox, relTime } from "./common.js";

export const title = "Settings";

function connectionPanel(state) {
  const be = state.backend;
  const conn = state.connection || {};
  const served = state.appConfig?.mode === "backend";
  const ui = state.page.connect || {};
  if (be && be.me) {
    const caps = be.capabilities || {};
    return html`<section class="panel" aria-labelledby="set-conn-h"><h2 id="set-conn-h">Backend</h2>
${notice("success", html`<p>Connected to <strong>${be.baseUrl}</strong> as <strong>${be.me.name}</strong> (${be.me.role}).</p>`, { title: "Connected" })}
${kv([["Name", be.me.name], ["Role", be.me.role], ["Authentication", be.me.auth], ["API version", caps.version || DASH],
    ["Upload limit", caps.max_upload_mb ? `${fmtInt(caps.max_upload_mb)} MB` : DASH],
    ["Workers online", caps.jobs ? `${fmtInt(caps.jobs.workers_online)} (${fmtInt(caps.jobs.queued)} queued, ${fmtInt(caps.jobs.running)} running)` : DASH],
    ["Data refresh", caps.refresh ? `${caps.refresh.enabled ? `every ${caps.refresh.interval_hours} hours` : "off"}, refresher ${caps.refresh.refresher_online ? "online" : "offline"}` : DASH],
    ["Key kept", served && be.me.auth !== "api-key" ? "no key needed (signed in by the proxy)" : conn.remember ? "on this device (localStorage)" : "for this tab only (sessionStorage)"]])}
${!(served && be.me.auth !== "api-key") ? html`<p><button type="button" class="btn" id="set-disconnect">${served ? "Forget the API key" : "Disconnect"}</button></p>` : ""}
</section>`;
  }
  const urlValue = served ? be?.baseUrl || "" : conn.url || ui.url || "";
  return html`<section class="panel" aria-labelledby="set-conn-h"><h2 id="set-conn-h">${served ? "Sign in to the backend" : "Connect a backend"}</h2>
${served ? html`<p>This dashboard is served by your platform backend at <strong>${urlValue}</strong>. Enter your API key.</p>`
    : html`<p>Without a backend the dashboard shows the published data and profiles files in your browser. Connect your team's backend (fraction-api) for
projects, uploads, training jobs and live data. The key is sent only to that backend, in the Authorization header.</p>`}
${state.ui.reconnect && !served ? notice("info", html`<p>A saved connection to <strong>${conn.url}</strong> is waiting: press Connect to reconnect (the browser may ask
for permission to reach your local network).</p>`) : ""}
<form id="set-connect" class="form-grid" novalidate>
${served ? "" : html`<div class="field span-2"><label for="set-url">Backend URL</label><input id="set-url" name="url" type="url" required value="${urlValue}" placeholder="https://fraction.example.com or http://localhost:8787" autocomplete="url" inputmode="url"></div>`}
<div class="field span-2"><label for="set-key">API key</label><input id="set-key" name="key" type="password" autocomplete="off" spellcheck="false" value="" placeholder="frc_..."${served && state.appConfig?.auth !== "api-key" ? raw(" disabled") : ""}>
<p class="hint">Create one with <code>fraction-api keys create --name you --role editor</code>. It is never put in a URL.</p></div>
<div class="field span-2"><label class="check"><input type="checkbox" id="set-remember" name="remember"${conn.remember ? raw(" checked") : ""}> Remember on this device</label>
<p class="hint">Off (the default): kept for this tab only and forgotten when you close it. On: kept in this browser until you disconnect.</p></div>
<div class="actions span-all"><button type="submit" class="btn primary" id="set-connect-btn"${ui.busy ? raw(" disabled") : ""}>${ui.busy ? "Connecting…" : "Connect"}</button></div>
</form>
<div id="set-connect-result" aria-live="polite">${ui.error ? html`${errorBox(ui.error, { title: "Could not connect" })}
${ui.tips?.length ? html`<ul class="tips">${ui.tips.map((t) => html`<li>${t}</li>`)}</ul>` : ""}` : ""}</div>
${served ? "" : html`<details><summary>How connecting works</summary>
<ul><li>The backend must allow this page's origin: <code>FRACTION_CORS_ORIGINS=${globalThis.location?.origin || "https://rahulatrkm.github.io"}</code>.</li>
<li>A backend on this computer (localhost) or your private network: Chrome asks once for "local network access". Allow it, or open the dashboard the
backend serves itself (no CORS, no permission prompt).</li>
<li>For local development: <code>node web/dev/mock-api.mjs --port 8787</code>, then connect to <code>http://localhost:8787</code> with the key <code>demo-admin</code>.</li></ul></details>`}
</section>`;
}

export function render(state) {
  const b = state.bundle;
  const theme = state.theme || "system";
  const eng = state.engine;
  return String(html`${pageHeader({ title: "Settings" })}
${connectionPanel(state)}
<section class="panel" aria-labelledby="set-theme-h"><h2 id="set-theme-h">Theme</h2>
<fieldset class="checks" id="set-theme"><legend>Colours</legend>
${[["system", "Follow the system"], ["light", "Light"], ["dark", "Dark"]].map(([v, l]) => html`<label class="check"><input type="radio" name="theme" value="${v}"${v === theme ? raw(" checked") : ""}> ${l}</label>`)}
</fieldset></section>
<section class="panel" aria-labelledby="set-about-h"><h2 id="set-about-h">About</h2>
${kv([["Mode", state.mode === "backend" ? `backend (${state.appConfig?.mode === "backend" ? "served by the backend" : "connected from this page"})` : "static (published data)"],
    ["Dashboard", state.version || DASH],
    ["Catalogue", b ? `${b.schema}, built ${fmtDateTime(b.generated_at)} by fraction-ml ${b.fraction_ml_version}${b.public ? ", public edition" : ""}` : state.bundleError || "not loaded"],
    ["Catalogue source", state.bundleSource === "api" ? "the backend (GET /api/v1/catalog/bundle)" : state.bundleSource === "static" ? "data/catalog.json" : DASH],
    ["Snapshot", b?.snapshot ? html`<code>${b.snapshot.id}</code> (${b.snapshot.source}, ${relTime(b.snapshot.created_at)})` : DASH],
    ["Engine", eng ? html`version ${eng.ENGINE_VERSION ?? "unknown"}${state.engineWarning ? html` ${badge("check", "warning")} ${state.engineWarning}` : ""}`
      : state.engineLoading ? "loading" : html`${badge("not loaded", "warning")} ${state.engineError || ""}`],
    ["Counts", b ? `${fmtInt(b.models.length)} models, ${fmtInt(b.gpus.length)} GPUs, ${fmtInt(b.offerings.length)} offerings, ${fmtInt(b.frontier.length)} frontier models` : DASH]])}
<p class="meta">No analytics, no external fonts, no third-party scripts. Files you profile without a backend never leave this browser.</p>
</section>`);
}

export function mount(root, state) {
  const app = state.app;
  root.querySelector("#set-theme")?.addEventListener("change", (e) => {
    if (e.target.name === "theme") app.setTheme(e.target.value);
  });
  root.querySelector("#set-disconnect")?.addEventListener("click", () => {
    app.disconnect();
    app.announce("Disconnected");
  });
  const form = root.querySelector("#set-connect");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const served = state.appConfig?.mode === "backend";
    const url = served ? state.backend?.baseUrl || state.appConfig.api_base : form.querySelector("#set-url").value.trim();
    const key = form.querySelector("#set-key").value.trim();
    const remember = form.querySelector("#set-remember").checked;
    const ui = { busy: true, url };
    state.page.connect = ui;
    const btn = form.querySelector("#set-connect-btn");
    btn.disabled = true;
    btn.textContent = "Connecting…";
    try {
      // The first request to the backend happens here, inside the click (Chrome's local network access prompt needs a user gesture).
      await app.connect({ url, apiKey: key || (served ? "" : state.connection?.apiKey || ""), remember });
      state.page.connect = {};
      app.announce(`Connected as ${state.backend.me.name}`);
      const next = state.route.query.next;
      if (next && /^\/[A-Za-z0-9/_-]*$/.test(next) && next !== "/settings") app.navigate(next);
      else app.rerender({ focus: "#set-conn-h" });
    } catch (err) {
      state.page.connect = { error: err, tips: explainConnectError(err, safeTarget(url)), url };
      app.rerender({ focus: "#set-connect-result" });
    }
  });
  return null;
}

function safeTarget(url) {
  try {
    const u = /^[a-z]+:\/\//i.test(url) ? url : `http://${url}`;
    return new URL(u).href;
  } catch {
    return url;
  }
}

