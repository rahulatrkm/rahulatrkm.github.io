// Client for the platform API v1 and its v1.1 additions (docs/PLATFORM_API.md). The API key travels only in the
// Authorization header: never in a URL, never logged. Requests to http:// backends on private or
// loopback addresses carry Chrome's targetAddressSpace option (local network access).

import { contentTypeFor, detectFormat } from "./lib/profile.js";

export const API_PREFIX = "/api/v1";

export class ApiError extends Error {
  constructor({ status = 0, code = "error", message = "Request failed", requestId = null, details = null, network = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
    this.network = network;
  }
}

const STATUS_CODES = { 400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large",
  422: "invalid", 429: "rate_limited", 500: "internal", 502: "bad_gateway", 503: "unavailable", 504: "timeout" };

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(?:1[6-9]|2\d|3[01])\./, /^169\.254\./];

function isLoopbackHost(h) {
  return h === "localhost" || h.endsWith(".localhost") || /^127\./.test(h) || h === "::1";
}

// "loopback" (localhost), "local" (private IPs, .local) or null, for http:// backends on another origin.
export function addressSpaceFor(url, pageUrl = globalThis.location?.href) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:") return null;
  if (pageUrl) {
    try {
      if (new URL(pageUrl).origin === u.origin) return null;
    } catch {
      // not a URL: treat the page as another origin
    }
  }
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopbackHost(h)) return "loopback";
  if (PRIVATE_V4.some((re) => re.test(h)) || h.endsWith(".local") || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return "local";
  return null;
}

export function isPrivateTarget(url) {
  return addressSpaceFor(url, null) !== null;
}

// "localhost:8787" -> "http://localhost:8787/api/v1"; "/api/v1" -> absolute on the page's origin.
export function normalizeBaseUrl(input, base = globalThis.location?.href) {
  let s = String(input ?? "").trim();
  if (!s) throw new Error("Enter the backend URL, for example https://fraction.example.com or http://localhost:8787");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !s.startsWith("/")) {
    const host = s.split(/[/:]/)[0].toLowerCase();
    s = `${isLoopbackHost(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.endsWith(".local") ? "http" : "https"}://${s}`;
  }
  let u;
  try {
    u = base ? new URL(s, base) : new URL(s);
  } catch {
    throw new Error(`Not a valid URL: ${s}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The backend URL must start with http:// or https://");
  if (u.username || u.password) throw new Error("Do not put credentials in the URL: use the API key field");
  let path = u.pathname.replace(/\/+$/, "");
  if (!path.endsWith(API_PREFIX)) path += API_PREFIX;
  u.pathname = path;
  u.search = "";
  u.hash = "";
  return u.href.replace(/\/+$/, "");
}

function newRequestId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `ui-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function filenameFrom(disposition, fallback) {
  const s = String(disposition || "");
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(s);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // fall through
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(s);
  return (plain ? plain[1].trim() : fallback).split(/[\\/]/).pop();
}

// Header values must be Latin-1: keep ASCII letters, digits and ._- in the X-Filename header.
export function asciiFilename(name) {
  const s = String(name || "data.csv").split(/[\\/]/).pop();
  return s.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-200) || "data.csv";
}

const enc = encodeURIComponent;

export function createApi({ baseUrl, apiKey = "", fetchImpl = null, pageUrl = globalThis.location?.href } = {}) {
  const base = String(baseUrl).replace(/\/+$/, "");
  const target = new URL(base);
  let sameOrigin = false;
  try {
    sameOrigin = Boolean(pageUrl) && new URL(pageUrl).origin === target.origin;
  } catch {
    sameOrigin = false;
  }
  const space = addressSpaceFor(base, pageUrl);
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  async function toError(res, requestId) {
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const e = body && typeof body.error === "object" && body.error ? body.error : {};
    const message = typeof e.message === "string" && e.message ? e.message
      : res.status === 401 ? "The backend did not accept the API key (401)." : `The backend answered ${res.status} ${res.statusText || ""}`.trim();
    return new ApiError({ status: res.status, code: e.code || STATUS_CODES[res.status] || "error", message,
      requestId: e.request_id || requestId || null, details: Array.isArray(e.details) ? e.details : null });
  }

  async function request(method, path, { query = null, json, body, headers = {}, etag = null, expect = "json", signal, root = false } = {}) {
    const url = new URL(root ? `${target.origin}${path}` : `${base}${path}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== null && v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const h = { Accept: expect === "json" ? "application/json" : "*/*", "X-Request-ID": newRequestId(), ...headers };
    if (apiKey) h.Authorization = `Bearer ${apiKey}`;
    if (etag) h["If-None-Match"] = etag;
    let payload = body;
    if (json !== undefined) {
      h["Content-Type"] = "application/json";
      payload = JSON.stringify(json);
    }
    const init = { method, headers: h, cache: "no-store", credentials: sameOrigin ? "same-origin" : "omit", mode: "cors", signal };
    if (payload !== undefined) init.body = payload;
    if (space) init.targetAddressSpace = space;
    let res;
    try {
      res = await doFetch(url.href, init);
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      throw new ApiError({ status: 0, code: "network", network: true,
        message: `Could not reach the backend at ${target.origin} (${e && e.message ? e.message : "network error"}).` });
    }
    const requestId = res.headers.get("X-Request-ID");
    if (res.status === 304) return { notModified: true, requestId };
    if (!res.ok) throw await toError(res, requestId);
    if (expect === "blob") {
      const blob = await res.blob();
      return { blob, filename: filenameFrom(res.headers.get("Content-Disposition"), path.split("/").pop()), contentType: res.headers.get("Content-Type"),
        requestId };
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new ApiError({ status: res.status, code: "bad_response", message: "The backend sent a response that is not JSON.", requestId });
      }
    }
    if (expect === "json+headers") return { data, etag: res.headers.get("ETag"), requestId };
    return data;
  }

  const list = (path, params) => request("GET", path, { query: params });

  return {
    baseUrl: base,
    origin: target.origin,
    addressSpace: space,
    hasKey: Boolean(apiKey),
    request,
    // system
    me: () => request("GET", "/me"),
    capabilities: () => request("GET", "/capabilities"),
    workers: () => request("GET", "/workers"),
    version: () => request("GET", "/version", { root: true }),
    // catalogue
    async catalogBundle(etag = null) {
      const r = await request("GET", "/catalog/bundle", { etag, expect: "json+headers" });
      if (r.notModified) return { notModified: true };
      return { bundle: r.data, etag: r.etag };
    },
    catalogSummary: () => request("GET", "/catalog/summary"),
    catalogModels: (params = {}) => list("/catalog/models", params),
    catalogModel: (id) => request("GET", `/catalog/models/${enc(id)}`),
    catalogGpus: () => request("GET", "/catalog/gpus"),
    // projects
    listProjects: (params = {}) => list("/projects", params),
    createProject: (body) => request("POST", "/projects", { json: body }),
    getProject: (pid) => request("GET", `/projects/${enc(pid)}`),
    updateProject: (pid, body) => request("PATCH", `/projects/${enc(pid)}`, { json: body }),
    deleteProject: (pid) => request("DELETE", `/projects/${enc(pid)}`),
    uploadDataset(pid, file, { filename = null, textCol = null, labelCol = null, format = null, signal } = {}) {
      const name = filename || file.name || "data.csv";
      const fmt = format || detectFormat(name);
      return request("PUT", `/projects/${enc(pid)}/dataset`, { query: { text_col: textCol, label_col: labelCol }, body: file, signal,
        headers: { "Content-Type": contentTypeFor(fmt), "X-Filename": asciiFilename(name) } });
    },
    getDataset: (pid) => request("GET", `/projects/${enc(pid)}/dataset`),
    getDatasetSample: (pid, limit = 20) => request("GET", `/projects/${enc(pid)}/dataset/sample`, { query: { limit } }),
    // v1.1: dataset versions, import by link (the source, with any token, travels only in the JSON body) and resumable uploads
    listDatasets: (pid) => request("GET", `/projects/${enc(pid)}/datasets`),
    importDataset: (pid, { source, format = null, textCol = null, labelCol = null }) => request("POST", `/projects/${enc(pid)}/datasets/import`,
      { json: { source, format: format || null, text_col: textCol || null, label_col: labelCol || null } }),
    createUpload: (pid, { filename, bytes, sha256 = null }, { signal } = {}) => request("POST", `/projects/${enc(pid)}/uploads`,
      { json: { filename, bytes, sha256: sha256 || null }, signal }),
    uploadPart: (uid, n, blob, { signal } = {}) => request("PUT", `/uploads/${enc(uid)}/parts/${Number(n)}`,
      { body: blob, signal, headers: { "Content-Type": "application/octet-stream" } }),
    getUpload: (uid, { signal } = {}) => request("GET", `/uploads/${enc(uid)}`, { signal }),
    completeUpload: (uid, { signal } = {}) => request("POST", `/uploads/${enc(uid)}/complete`, { json: {}, signal }),
    deleteUpload: (uid) => request("DELETE", `/uploads/${enc(uid)}`),
    saveConfig: (pid, configYaml) => request("PUT", `/projects/${enc(pid)}/config`, { json: { config_yaml: configYaml } }),
    getConfig: (pid) => request("GET", `/projects/${enc(pid)}/config`),
    createJob: (pid, { stages = null, force = false } = {}) => request("POST", `/projects/${enc(pid)}/jobs`,
      { json: stages && stages.length ? { stages, force } : { force } }),
    projectResults: (pid) => request("GET", `/projects/${enc(pid)}/results`),
    // v1.1: retraining plans
    createPlan: (pid, planRequest) => request("POST", `/projects/${enc(pid)}/plans`, { json: planRequest }),
    listPlans: (pid) => request("GET", `/projects/${enc(pid)}/plans`),
    getPlan: (planId) => request("GET", `/plans/${enc(planId)}`),
    runPlanOption: (planId, optionId) => request("POST", `/plans/${enc(planId)}/options/${enc(optionId)}/run`, { json: {} }),
    // jobs
    listJobs: (params = {}) => list("/jobs", params),
    getJob: (jid) => request("GET", `/jobs/${enc(jid)}`),
    jobLogs: (jid, offset = 0) => request("GET", `/jobs/${enc(jid)}/logs`, { query: { offset } }),
    cancelJob: (jid) => request("POST", `/jobs/${enc(jid)}/cancel`, { json: {} }),
    jobResults: (jid) => request("GET", `/jobs/${enc(jid)}/results`),
    downloadArtifact: (jid, path) => request("GET", `/jobs/${enc(jid)}/artifacts/${String(path).split("/").map(enc).join("/")}`, { expect: "blob" }),
    // data refresh
    refreshStatus: () => request("GET", "/refresh/status"),
    refreshRuns: (params = {}) => list("/refresh/runs", params),
    refreshRun: (rid) => request("GET", `/refresh/runs/${enc(rid)}`),
    triggerRefresh: (sources = null) => request("POST", "/refresh", { json: sources && sources.length ? { sources } : {} }),
    snapshots: () => request("GET", "/refresh/snapshots"),
    activateSnapshot: (sid) => request("POST", `/refresh/snapshots/${enc(sid)}/activate`, { json: {} }),
    // admin
    audit: (params = {}) => list("/audit", params),
  };
}

// Plain words for a failed connection attempt, including the local-network-access case.
export function explainConnectError(err, url, pageUrl = globalThis.location?.href) {
  const tips = [];
  if (err instanceof ApiError && !err.network) {
    if (err.status === 401) tips.push("Check the API key (keys look like fraction_... and are created with `fraction-api keys create`).");
    if (err.status === 403) tips.push("This key has a service role (worker or refresher); use a user key (viewer, editor or admin).");
    if (err.status === 404) tips.push("Nothing answers at this URL under /api/v1: check the backend URL.");
    return tips;
  }
  let target = null;
  try {
    target = new URL(url);
  } catch {
    return tips;
  }
  let page = null;
  try {
    page = pageUrl ? new URL(pageUrl) : null;
  } catch {
    page = null;
  }
  const space = addressSpaceFor(url, pageUrl) || (isPrivateTarget(url) ? "local" : null);
  if (page && page.origin !== target.origin) {
    tips.push(`The backend must allow this page's origin: set FRACTION_CORS_ORIGINS=${page.origin} on fraction-api.`);
  }
  if (space) {
    tips.push("This page is asking to reach a device on your local network or this computer. In Chrome, allow it: click the icon left of the "
      + "address bar, open Site settings and set \"Local network access\" to Allow, then press Connect again.");
    tips.push("Or open the dashboard that the backend serves itself (fraction-api with FRACTION_WEB_DIR) at the backend's own address: it needs no CORS and no "
      + "local network permission.");
  }
  if (page && page.protocol === "https:" && target.protocol === "http:" && !space) {
    tips.push("An https page cannot call an http backend on a public address (mixed content): serve the backend over HTTPS.");
  }
  if (!tips.length) tips.push("Check that the backend is running and reachable from this computer.");
  return tips;
}
