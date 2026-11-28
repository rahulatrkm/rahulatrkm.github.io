// Escaping template helper. Every page renders HTML strings through `html` so that untrusted
// values (catalogue text, API responses, file contents) are always escaped.
//
//   html`<td>${model.name}</td>`        -> the name is escaped
//   html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`  -> nested templates are kept as HTML
//   raw(trustedMarkup)                   -> only for markup this code built itself

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"'`]/g, (c) => ESCAPES[c]);
}

export class SafeHtml {
  constructor(value) {
    this.value = value;
  }

  toString() {
    return this.value;
  }
}

export function raw(markup) {
  return new SafeHtml(markup === null || markup === undefined ? "" : String(markup));
}

function piece(v) {
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(piece).join("");
  if (v === null || v === undefined || v === false || v === true) return "";
  return escapeHtml(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += piece(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

// Joins already-safe fragments (or escapes plain strings) with a separator.
export function join(items, sep = "") {
  return raw(items.map(piece).join(piece(sep)));
}

// An absolute http(s) URL, or null. Links to anything else (javascript:, data:, relative paths
// from data files) are never rendered as links.
export function safeUrl(url) {
  if (typeof url !== "string") return null;
  const s = url.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// External link that opens in a new tab; falls back to plain text when the URL is not http(s).
export function extLink(url, text) {
  const href = safeUrl(url);
  const label = text === undefined || text === null || text === "" ? url : text;
  if (!href) return html`<span>${label}</span>`;
  return html`<a href="${href}" rel="noopener noreferrer" target="_blank">${label}<span class="visually-hidden"> (opens in a new tab)</span></a>`;
}

// Short host name for link labels ("huggingface.co").
export function hostOf(url) {
  const href = safeUrl(url);
  if (!href) return "";
  return new URL(href).host.replace(/^www\./, "");
}
