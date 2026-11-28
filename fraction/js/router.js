// Hash routes ("#/models/qwen3.5-4b?tab=prices") so GitHub Pages needs no rewrites, and filters
// live in the hash query so every view can be shared as a link. Pure functions (tested in Node).

export function parseQuery(qs) {
  const out = {};
  const s = String(qs || "").replace(/^\?/, "");
  if (!s) return out;
  for (const part of s.split("&")) {
    if (!part) continue;
    const i = part.indexOf("=");
    const k = decodePart(i < 0 ? part : part.slice(0, i));
    const v = i < 0 ? "" : decodePart(part.slice(i + 1));
    if (k) out[k] = v;
  }
  return out;
}

function decodePart(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

function encodePart(s) {
  return encodeURIComponent(s).replace(/%2C/gi, ",").replace(/%3A/gi, ":").replace(/%2F/gi, "/");
}

// Values that are null, undefined, "" or false are left out; arrays become comma lists; true becomes "1".
export function buildQuery(query) {
  const parts = [];
  for (const [k, v] of Object.entries(query || {})) {
    if (v === null || v === undefined || v === "" || v === false) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    const s = v === true ? "1" : Array.isArray(v) ? v.join(",") : String(v);
    parts.push(`${encodePart(k)}=${encodePart(s)}`);
  }
  return parts.join("&");
}

export function normalizePath(path) {
  let p = String(path || "/").trim();
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/$/, "");
  return p;
}

export function parseHash(hash) {
  let s = String(hash || "").replace(/^#!?/, "");
  const q = s.indexOf("?");
  const rawPath = q < 0 ? s : s.slice(0, q);
  s = q < 0 ? "" : s.slice(q + 1);
  const path = normalizePath(rawPath || "/");
  const segments = path.split("/").filter(Boolean).map(decodePart);
  return { path, segments, query: parseQuery(s) };
}

// buildHash("/models", {q: "qwen"}) -> "#/models?q=qwen"; segments given as an array are encoded.
export function buildHash(path, query) {
  const p = Array.isArray(path) ? `/${path.map((x) => encodeURIComponent(String(x))).join("/")}` : normalizePath(path);
  const qs = buildQuery(query);
  return `#${p}${qs ? `?${qs}` : ""}`;
}

// routes: [{pattern: "/models/:id", ...}]; returns {route, params} or null.
export function matchRoute(routes, path) {
  const segs = normalizePath(path).split("/").filter(Boolean);
  for (const route of routes) {
    const pat = route.pattern.split("/").filter(Boolean);
    if (pat.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      if (pat[i].startsWith(":")) params[pat[i].slice(1)] = decodePart(segs[i]);
      else if (pat[i] !== segs[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return null;
}

export function listParam(query, key) {
  const v = query?.[key];
  if (!v) return [];
  return String(v).split(",").map((x) => x.trim()).filter(Boolean);
}

export function numParam(query, key, fallback = null, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const v = query?.[key];
  if (v === undefined || v === null || String(v).trim() === "") return fallback;
  const n = Number(String(v).replace(/[,_\s]/g, ""));
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return integer ? Math.round(n) : n;
}

export function boolParam(query, key, fallback = false) {
  const v = query?.[key];
  if (v === undefined || v === null || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(v).toLowerCase());
}

// The query with some keys changed (null removes a key); used when a filter changes.
export function withQuery(query, changes) {
  const out = { ...(query || {}) };
  for (const [k, v] of Object.entries(changes || {})) {
    if (v === null || v === undefined || v === "" || v === false) delete out[k];
    else out[k] = v;
  }
  return out;
}
