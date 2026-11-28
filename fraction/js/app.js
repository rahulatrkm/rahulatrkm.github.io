// The application shell: mode (static or backend), the catalogue and engine, hash routing, page
// rendering with focus management, and the actions pages call (setQuery, navigate, connect...).

import { parseHash, buildHash, matchRoute, withQuery } from "./router.js";
import { ROUTES, NAV, NOT_FOUND } from "./routes.js";
import { createApi, normalizeBaseUrl, addressSpaceFor } from "./api.js";
import { loadAppConfig, loadStaticBundle, loadEngine, checkBundle } from "./data.js";
import * as storage from "./lib/storage.js";
import { html, raw } from "./lib/html.js";

export const DASHBOARD_VERSION = "0.3.0";

export function createState(app = null) {
  return {
    mode: "static", appConfig: null, connection: null, backend: null, api: null,
    bundle: null, bundleSource: null, bundleEtag: null, bundleError: null, bundleNotice: null,
    engine: null, engineError: null, engineWarning: null, engineLoading: true, catalog: null,
    route: null, page: {}, onboard: null, theme: "system", ui: {}, app, version: DASHBOARD_VERSION,
    // Resumable uploads in progress, by project id: they outlive page changes in this tab.
    uploads: new Map(),
  };
}

export function uploadsActive(state) {
  return [...(state?.uploads?.values() || [])].some((u) => u && u.active);
}

function sameBase(a, b) {
  try {
    return normalizeBaseUrl(a, globalThis.location?.href) === normalizeBaseUrl(b, globalThis.location?.href);
  } catch {
    return false;
  }
}

function captureFocus(doc, container) {
  const el = doc.activeElement;
  if (!el || el === doc.body || !container.contains(el)) return null;
  const out = { id: el.id || null, tag: el.tagName, text: el.textContent, sortKey: el.dataset?.sortKey || null, sortPrefix: el.dataset?.sortPrefix || "",
    anchor: el.closest("[id]")?.id || null, scrollTop: el.scrollTop || 0 };
  try {
    if (typeof el.selectionStart === "number") {
      out.start = el.selectionStart;
      out.end = el.selectionEnd;
    }
  } catch {
    // inputs such as checkboxes have no selection
  }
  return out;
}

function restoreFocus(doc, view, saved) {
  if (!saved) return;
  let el = saved.id ? doc.getElementById(saved.id) : null;
  if (!el && saved.sortKey) {
    el = [...view.querySelectorAll("[data-sort-key]")].find((b) => b.dataset.sortKey === saved.sortKey && (b.dataset.sortPrefix || "") === saved.sortPrefix) || null;
  }
  if (!el && saved.anchor) {
    const scope = doc.getElementById(saved.anchor);
    if (scope) el = [...scope.querySelectorAll(saved.tag)].find((x) => x.textContent === saved.text) || null;
  }
  if (!el || !view.contains(el)) return;
  el.focus({ preventScroll: true });
  if (saved.start !== undefined) {
    try {
      el.setSelectionRange(saved.start, saved.end);
    } catch {
      // not a text field any more
    }
  }
  if (saved.scrollTop) el.scrollTop = saved.scrollTop;
}

function crashMarkup(err) {
  return String(html`<header class="page-header"><h1 tabindex="-1">This page could not be shown</h1></header>
<div class="notice notice-error" role="alert"><p>${err && err.message ? err.message : String(err)}</p><p><a href="#/">Go to the overview</a></p></div>`);
}

export class App {
  constructor(doc) {
    this.doc = doc;
    this.win = doc.defaultView;
    this.state = createState(this);
    this.cleanup = null;
    this.seq = 0;
    this.navKey = null;
    this.navOpen = false;
    this.painted = false;
  }

  async start() {
    this.setTheme(storage.loadTheme(), { save: false });
    this.wireShell();
    this.renderChrome();
    this.state.appConfig = await loadAppConfig();
    const enginePromise = loadEngine().then(({ engine, error, warning }) => {
      this.state.engine = engine;
      this.state.engineError = error;
      this.state.engineWarning = warning || null;
      this.state.engineLoading = false;
      this.buildCatalog();
    });
    try {
      await this.initBackend();
    } catch (e) {
      this.state.ui.connectError = e;
      if (this.state.appConfig.mode === "backend" && !this.state.backend?.baseUrl) {
        this.state.mode = "static";
        this.state.backend = null;
      }
    }
    await this.loadBundle();
    this.renderChrome();
    this.win.addEventListener("hashchange", () => this.route());
    await this.route();
    await enginePromise;
    this.rerender();
  }

  // ------------------------------------------------------------------ backend connection
  async localNetworkGranted() {
    try {
      const p = await this.win.navigator.permissions?.query({ name: "local-network-access" });
      return p?.state === "granted";
    } catch {
      return false;
    }
  }

  async initBackend() {
    const cfg = this.state.appConfig;
    const saved = storage.loadConnection();
    if (cfg.mode === "backend") {
      this.state.mode = "backend";
      const base = normalizeBaseUrl(cfg.api_base || "/api/v1", this.win.location.href);
      const key = saved && sameBase(saved.url, base) ? saved.apiKey : "";
      this.state.connection = { url: base, apiKey: "", remember: Boolean(saved?.remember) };
      this.state.backend = { baseUrl: base, me: null, served: true };
      if (cfg.auth !== "api-key" || key) {
        try {
          await this.connect({ url: base, apiKey: key, remember: Boolean(saved?.remember), load: false });
        } catch (e) {
          this.state.ui.connectError = e;
        }
      }
      return;
    }
    if (!saved) return;
    this.state.connection = { url: saved.url, apiKey: saved.apiKey, remember: saved.remember };
    let base;
    try {
      base = normalizeBaseUrl(saved.url, this.win.location.href);
    } catch {
      return;
    }
    // A private or loopback backend: the first request must come from a click unless the permission is already granted.
    if (addressSpaceFor(base, this.win.location.href) && !(await this.localNetworkGranted())) {
      this.state.ui.reconnect = true;
      return;
    }
    try {
      await this.connect({ ...saved, load: false });
    } catch (e) {
      this.state.ui.connectError = e;
      this.state.ui.reconnect = true;
    }
  }

  // Tests the connection with GET /me and /capabilities, then loads the live catalogue.
  async connect({ url, apiKey = "", remember = false, load = true }) {
    const served = this.state.appConfig?.mode === "backend";
    const base = normalizeBaseUrl(url, this.win.location.href);
    const api = createApi({ baseUrl: base, apiKey });
    const me = await api.me();
    const capabilities = await api.capabilities();
    this.state.api = api;
    this.state.backend = { baseUrl: base, me, capabilities, served };
    this.state.connection = { url: served ? base : url, apiKey, remember };
    this.state.mode = "backend";
    this.state.ui.reconnect = false;
    this.state.ui.connectError = null;
    if (apiKey || !served) storage.saveConnection({ url: served ? base : url, apiKey, remember });
    if (load) {
      // Show the signed-in user (and drop the Reconnect banner) before the live catalogue arrives.
      this.renderChrome();
      await this.loadBundle({ force: true });
      this.renderChrome();
    }
    return me;
  }

  disconnect() {
    storage.clearConnection();
    for (const up of this.state.uploads.values()) up.pause();
    this.state.uploads.clear();
    const served = this.state.appConfig?.mode === "backend";
    const base = this.state.backend?.baseUrl || null;
    this.state.api = null;
    this.state.connection = served ? { url: base, apiKey: "", remember: false } : null;
    this.state.backend = served ? { baseUrl: base, me: null, served: true } : null;
    this.state.mode = served ? "backend" : "static";
    this.state.ui.reconnect = false;
    this.state.ui.connectError = null;
    this.state.page = {};
    return this.loadBundle({ force: true }).then(() => {
      this.renderChrome();
      this.rerender();
    });
  }

  // ------------------------------------------------------------------ catalogue and engine
  setBundle(bundle, source, etag) {
    const s = this.state;
    s.bundle = bundle;
    s.bundleSource = source;
    s.bundleEtag = etag;
    s.bundleError = null;
    s.page.costKey = null;
    s.page.recKey = null;
    if (s.onboard) {
      s.onboard.recKey = null;
      s.onboard.costKey = null;
    }
    this.buildCatalog();
  }

  buildCatalog() {
    const s = this.state;
    s.catalog = null;
    if (!s.engine || !s.bundle) return;
    try {
      s.catalog = s.engine.createCatalog(s.bundle);
    } catch (e) {
      s.engineError = `the engine could not read the catalogue: ${e.message}`;
    }
  }

  // Backend mode: GET /catalog/bundle with If-None-Match (304 keeps the copy in memory). Static mode,
  // or when the backend has no snapshot: data/catalog.json.
  async loadBundle({ force = false } = {}) {
    const s = this.state;
    if (s.api) {
      try {
        const r = await s.api.catalogBundle(s.bundleSource === "api" && s.bundle ? s.bundleEtag : null);
        if (!r.notModified) this.setBundle(checkBundle(r.bundle), "api", r.etag);
        s.bundleNotice = null;
        return;
      } catch (e) {
        s.bundleNotice = `The live catalogue could not be loaded from the backend (${e.message}${e.requestId ? `, request ${e.requestId}` : ""}); `
          + "showing the published data instead.";
      }
    }
    if (s.bundleSource === "static" && s.bundle && !force) return;
    try {
      this.setBundle(await loadStaticBundle(), "static", null);
    } catch (e) {
      if (!s.bundle) s.bundleError = e.message;
    }
  }

  async reloadBundle() {
    await this.loadBundle();
    this.renderChrome();
  }

  // ------------------------------------------------------------------ routing and rendering
  async route() {
    const hash = this.win.location.hash;
    if (hash && !hash.startsWith("#/")) {
      if (this.state.route) return;
      this.win.history.replaceState(null, "", "#/");
    }
    const { path, query } = parseHash(this.win.location.hash || "#/");
    const m = matchRoute(ROUTES, path) || { route: NOT_FOUND, params: {} };
    const prev = this.state.route;
    const samePage = Boolean(prev) && prev.path === path;
    this.state.route = { path, query, params: m.params, def: m.route };
    if (!samePage) this.state.page = {};
    this.state.ui.reason = samePage ? "query" : "route";
    this.navOpen = false;
    await this.renderRoute({ load: !samePage || Boolean(m.route.page.reloadOnQuery) });
  }

  async renderRoute({ load = false, quiet = false, focus = null } = {}) {
    const seq = ++this.seq;
    const page = this.state.route.def.page;
    if (load && typeof page.load === "function") {
      this.state.page.error = null;
      if (!quiet) {
        this.state.page.loading = true;
        this.paint();
      }
      try {
        await page.load(this.state);
      } catch (e) {
        if (seq === this.seq) this.state.page.error = e;
      }
      if (seq !== this.seq) return;
      this.state.page.loading = false;
    }
    this.paint({ focus });
  }

  paint({ focus = null } = {}) {
    const main = this.doc.getElementById("main");
    if (!main || !this.state.route) return;
    const page = this.state.route.def.page;
    const reason = this.state.ui.reason;
    const saved = reason === "route" ? null : captureFocus(this.doc, main);
    if (this.cleanup) {
      try {
        this.cleanup();
      } catch (e) {
        console.error(e);
      }
      this.cleanup = null;
    }
    let markup;
    try {
      markup = page.render(this.state);
    } catch (e) {
      console.error(e);
      markup = crashMarkup(e);
    }
    const view = this.doc.createElement("div");
    view.className = "view";
    view.innerHTML = markup;
    main.replaceChildren(view);
    main.setAttribute("aria-busy", this.state.page.loading ? "true" : "false");
    const t = typeof page.title === "function" ? page.title(this.state) : page.title;
    this.doc.title = t ? `${t} · Fraction` : "Fraction";
    try {
      this.cleanup = typeof page.mount === "function" ? page.mount(view, this.state) || null : null;
    } catch (e) {
      console.error(e);
    }
    this.renderChrome();
    if (focus) {
      const el = view.querySelector(focus);
      if (el) {
        if (!el.matches("a, button, input, select, textarea, [tabindex]")) el.setAttribute("tabindex", "-1");
        el.focus();
      }
    } else if (reason === "route") {
      // Move focus to the new page's heading after in-app navigation (not on the first load), once its data is in.
      if (!this.state.page.loading) {
        if (this.painted) {
          this.win.scrollTo(0, 0);
          view.querySelector("h1")?.focus({ preventScroll: true });
        }
        this.announce(t || "");
      }
    } else restoreFocus(this.doc, view, saved);
    if (!this.state.page.loading) {
      this.state.ui.reason = "refresh";
      this.painted = true;
    }
  }

  rerender({ focus = null } = {}) {
    if (!this.state.route) return;
    if (this.state.ui.reason !== "route") this.state.ui.reason = "refresh";
    this.paint({ focus });
  }

  reload({ quiet = false } = {}) {
    if (!this.state.route) return Promise.resolve();
    this.state.ui.reason = "refresh";
    return this.renderRoute({ load: true, quiet });
  }

  setQuery(changes, { replace = true } = {}) {
    const r = this.state.route;
    if (!r) return Promise.resolve();
    const query = withQuery(r.query, changes);
    const hash = buildHash(r.path, query);
    if (replace) this.win.history.replaceState(null, "", hash);
    else this.win.history.pushState(null, "", hash);
    r.query = query;
    this.state.ui.reason = "query";
    return this.renderRoute({ load: Boolean(r.def.page.reloadOnQuery) });
  }

  navigate(path, query = null) {
    const hash = buildHash(path, query);
    if (this.win.location.hash === hash) return this.route();
    this.win.location.hash = hash;
    return Promise.resolve();
  }

  // ------------------------------------------------------------------ helpers for pages
  announce(message) {
    const live = this.doc.getElementById("live");
    if (!live) return;
    live.textContent = "";
    this.win.setTimeout(() => {
      live.textContent = message;
    }, 60);
  }

  setTheme(theme, { save = true } = {}) {
    const t = theme === "light" || theme === "dark" ? theme : "system";
    this.state.theme = t;
    const root = this.doc.documentElement;
    if (t === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", t);
    if (save) storage.saveTheme(t);
  }

  download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = this.doc.createElement("a");
    a.href = url;
    a.download = filename;
    a.hidden = true;
    this.doc.body.append(a);
    a.click();
    a.remove();
    this.win.setTimeout(() => URL.revokeObjectURL(url), 60000);
    this.announce(`${filename} downloaded`);
  }

  async copy(text) {
    try {
      await this.win.navigator.clipboard.writeText(text);
      this.announce("Copied to the clipboard");
    } catch {
      const ta = this.doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.className = "visually-hidden";
      this.doc.body.append(ta);
      ta.select();
      let ok = false;
      try {
        ok = this.doc.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
      this.announce(ok ? "Copied to the clipboard" : "Copying failed: select the text and copy it");
    }
  }

  // ------------------------------------------------------------------ the page frame
  wireShell() {
    this.doc.getElementById("skip-link")?.addEventListener("click", (e) => {
      e.preventDefault();
      const h1 = this.doc.querySelector("#main h1");
      (h1 || this.doc.getElementById("main")).focus();
    });
    this.doc.getElementById("site-nav")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.navOpen) {
        this.navOpen = false;
        this.navKey = null;
        this.renderNav();
        this.doc.querySelector("#site-nav .nav-toggle")?.focus();
      }
    });
    this.doc.getElementById("site-nav")?.addEventListener("click", (e) => {
      const toggle = e.target.closest(".nav-toggle");
      if (toggle) {
        this.navOpen = !this.navOpen;
        this.navKey = null;
        this.renderNav();
        this.doc.querySelector("#site-nav .nav-toggle")?.focus();
      } else if (e.target.closest("a") && this.navOpen) {
        this.navOpen = false;
        this.navKey = null;
      }
    });
    // Leaving the page stops an upload: ask first (it can still resume later by choosing the same file again).
    this.win.addEventListener("beforeunload", (e) => {
      if (!uploadsActive(this.state)) return;
      e.preventDefault();
      e.returnValue = "";
    });
    // Print the full results: open every <details> while printing, then restore.
    let opened = [];
    this.win.addEventListener("beforeprint", () => {
      opened = [...this.doc.querySelectorAll("main details:not([open])")];
      opened.forEach((d) => d.setAttribute("open", ""));
    });
    this.win.addEventListener("afterprint", () => {
      opened.forEach((d) => d.removeAttribute("open"));
      opened = [];
    });
    this.doc.getElementById("banner")?.addEventListener("click", (e) => {
      if (e.target.closest("[data-banner-close]")) {
        this.state.bundleNotice = null;
        this.renderBanner();
      }
    });
  }

  renderChrome() {
    this.renderNav();
    this.renderStatus();
    this.renderBanner();
  }

  renderNav() {
    const nav = this.doc.getElementById("site-nav");
    if (!nav) return;
    const current = this.state.route?.def?.nav || null;
    const backend = this.state.mode === "backend";
    const key = `${current}|${backend}|${this.navOpen}`;
    if (key === this.navKey) return;
    this.navKey = key;
    nav.innerHTML = String(html`<button type="button" class="nav-toggle" aria-expanded="${this.navOpen ? "true" : "false"}" aria-controls="nav-list">Menu</button>
<ul id="nav-list"${this.navOpen ? raw(' class="open"') : ""}>${NAV.map((n) => html`<li><a href="${buildHash(n.path)}"${n.id === current ? raw(' aria-current="page"') : ""}>${n.label}${n.backend && !backend ? html`<span class="nav-note"> (backend)</span>` : ""}</a></li>`)}</ul>`);
  }

  renderStatus() {
    const el = this.doc.getElementById("mode-status");
    if (!el) return;
    const s = this.state;
    let content;
    if (s.mode === "backend" && s.backend?.me) {
      let host = s.backend.baseUrl;
      try {
        host = new URL(s.backend.baseUrl).host;
      } catch {
        host = s.backend.baseUrl;
      }
      content = html`<span class="dot dot-on" aria-hidden="true"></span> <a href="${buildHash("/settings")}">${host}</a> · ${s.backend.me.name} (${s.backend.me.role})`;
    } else if (s.mode === "backend") {
      content = html`<span class="dot dot-warn" aria-hidden="true"></span> <a href="${buildHash("/settings")}">Sign in to the backend</a>`;
    } else {
      content = html`<span class="dot" aria-hidden="true"></span> Published data · <a href="${buildHash("/settings")}">Connect a backend</a>`;
    }
    el.innerHTML = String(content);
  }

  renderBanner() {
    const el = this.doc.getElementById("banner");
    if (!el) return;
    const s = this.state;
    const parts = [];
    if (s.ui.reconnect && s.connection?.url) {
      parts.push(html`<div class="notice notice-info" role="status"><p>Saved backend <strong>${s.connection.url}</strong> is not connected yet.
<a class="btn small" href="${buildHash("/settings", { next: s.route?.path || "/" })}">Reconnect</a></p>
${s.ui.connectError ? html`<p class="meta">${s.ui.connectError.message}</p>` : ""}</div>`);
    } else if (s.ui.connectError && s.mode === "backend" && !s.backend?.me) {
      parts.push(html`<div class="notice notice-warning" role="status"><p>Could not sign in to the backend: ${s.ui.connectError.message}
<a href="${buildHash("/settings")}">Settings</a></p></div>`);
    }
    if (s.bundleNotice) {
      parts.push(html`<div class="notice notice-warning" role="status"><p>${s.bundleNotice} <button type="button" class="btn small" data-banner-close>Dismiss</button></p></div>`);
    }
    el.innerHTML = String(html`${parts}`);
  }
}
