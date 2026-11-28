// Large datasets (docs/PLATFORM_API.md, v1.1): the sources accepted by "import by link", dataset
// versions and their profiles. Pure functions: no DOM, no network.

export const DATASET_FORMATS = ["csv", "tsv", "jsonl", "json", "parquet"];
export const FORMAT_LABELS = { csv: "CSV", tsv: "TSV", jsonl: "JSON Lines", json: "JSON array", parquet: "Parquet" };
export const COMPRESSIONS = ["gz", "bz2", "xz", "zst"];
// FRACTION_DATASET_URL_HOSTS by default; a backend may allow other hosts.
export const DEFAULT_URL_HOSTS = ["*.blob.core.windows.net", "*.dfs.core.windows.net", "huggingface.co", "*.hf.co", "*.amazonaws.com"];
export const SOURCE_EXAMPLES = [
  "https://myaccount.blob.core.windows.net/data/tickets.parquet?sv=…&sig=…",
  "hf://datasets/<org>/<name>[/<config>][/<split>]",
  "path:/mnt/datasets/tickets/",
];

const EXTENSIONS = { csv: "csv", tsv: "tsv", tab: "tsv", jsonl: "jsonl", ndjson: "jsonl", json: "json", parquet: "parquet", pq: "parquet" };
const SEGMENT = /^[A-Za-z0-9._-]+$/;
// Query parameters that carry credentials: Azure SAS, S3 presigned URLs and generic tokens.
const TOKEN_PARAM = /^(sig|se|sp|sv|sr|st|skoid|sktid|ske|sks|skv|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|token|access_token|signature|key|code|auth)$/i;
const OTHER_SCHEMES = { s3: "an S3 presigned https:// URL", gs: "a signed https:// URL", az: "an Azure Blob SAS https:// URL", abfs: "an Azure Data Lake SAS https:// URL",
  abfss: "an Azure Data Lake SAS https:// URL", wasb: "an Azure Blob SAS https:// URL", wasbs: "an Azure Blob SAS https:// URL", file: "path:/… on the workers' shared storage" };

export function hostMatches(host, patterns = DEFAULT_URL_HOSTS) {
  const h = String(host || "").toLowerCase();
  return patterns.some((pat) => {
    const p = String(pat).trim().toLowerCase();
    if (!p) return false;
    if (p.startsWith("*.")) return h.endsWith(p.slice(1)) && h.length > p.length - 1;
    return h === p;
  });
}

// "tickets.csv.gz" -> {format: "csv", compression: "gz"}; unknown extensions give format null.
export function formatFromName(name) {
  let last = String(name || "").split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop().toLowerCase();
  let compression = null;
  const c = /\.([a-z0-9]+)$/.exec(last);
  if (c && COMPRESSIONS.includes(c[1])) {
    compression = c[1];
    last = last.slice(0, -c[0].length);
  }
  const m = /\.([a-z0-9]+)$/.exec(last);
  return { format: (m && EXTENSIONS[m[1]]) || null, compression };
}

// What a source looks like without its credentials: no user info, query string or fragment.
export function redactSource(source) {
  const s = String(source || "").trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return s.split(/[?#]/)[0];
    }
  }
  return s.split(/[?#]/)[0];
}

// A readable name for a dataset from its source: the file or folder name, or the Hugging Face dataset name.
export function sourceName(source) {
  const s = redactSource(source);
  if (/^hf:\/\//i.test(s)) {
    const parts = s.slice(5).split("/").filter(Boolean);
    return parts[0] === "datasets" ? parts[2] || parts[1] || "dataset" : parts.pop() || "dataset";
  }
  const body = s.replace(/^(upload|path):/i, "").replace(/^https?:\/\/[^/]+/i, "");
  let last = body.replace(/\/+$/, "").split("/").pop() || "dataset";
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep it as it is
  }
  return last;
}

function hfSuggestion(u) {
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts[0] !== "datasets" || parts.length < 3) return null;
  if (parts.length > 3 && !["tree", "viewer"].includes(parts[3])) return null;
  return `hf://datasets/${parts[1]}/${parts[2]}`;
}

// Checks a source typed into "Import by link". Returns {ok, kind, source, display, format, compression, errors, notes,
// suggestion, hasToken, host}. The backend checks again (allowed hosts, FRACTION_DATASET_ROOTS).
export function parseSource(input, { allowedHosts = DEFAULT_URL_HOSTS } = {}) {
  const source = String(input ?? "").trim();
  const out = { ok: false, kind: null, source, display: redactSource(source), format: null, compression: null, errors: [], notes: [], suggestion: null,
    hasToken: false, host: null };
  const fail = (msg, suggestion = null) => {
    out.errors.push(msg);
    if (suggestion) out.suggestion = suggestion;
    return out;
  };
  if (!source) return fail("Enter a link: https://…, hf://datasets/… or path:/…");
  if (/\s/.test(source)) return fail("A link cannot contain spaces or line breaks.");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(source)?.[1]?.toLowerCase() || null;
  if (scheme === "http") return fail("Use https://: the backend refuses plain http links.");
  if (scheme === "https") {
    let u;
    try {
      u = new URL(source);
    } catch {
      return fail("This is not a valid https:// link.");
    }
    out.kind = "https";
    out.host = u.hostname.toLowerCase();
    if (!out.host) return fail("The link has no host name.");
    if (u.username || u.password) return fail("Remove the user name and password from the link; use a SAS or presigned link instead.");
    const keys = [...u.searchParams.keys()];
    out.hasToken = keys.some((k) => TOKEN_PARAM.test(k));
    if (out.hasToken) {
      out.notes.push("This link carries an access token. It goes only to your backend, which keeps it server-side and gives it only to the "
        + "workers; the dashboard never shows it again. Prefer a short-lived, read-only token.");
    } else if (u.search.length > 1) {
      out.notes.push("The part after ? stays on the backend: the dashboard shows the link without it.");
    }
    if (!hostMatches(out.host, allowedHosts)) {
      out.notes.push(`Your backend reads links only from the hosts in FRACTION_DATASET_URL_HOSTS (by default ${DEFAULT_URL_HOSTS.join(", ")}). `
        + `If ${out.host} is not on its list, the import is refused.`);
    }
    if (out.host === "huggingface.co" || out.host.endsWith(".huggingface.co")) {
      const hf = hfSuggestion(u);
      if (hf) {
        out.suggestion = hf;
        out.notes.push(`This is a dataset's web page, not a file. To read the dataset's Parquet files, use ${hf}.`);
      }
    }
    Object.assign(out, formatFromName(u.pathname));
    out.ok = true;
    return out;
  }
  if (scheme === "hf") {
    out.kind = "hf";
    const parts = source.slice(5).split("/");
    while (parts.length && parts[parts.length - 1] === "") parts.pop();
    if (parts[0] !== "datasets") {
      const guess = parts.length >= 2 && parts.length <= 4 && parts.every((p) => SEGMENT.test(p)) ? `hf://datasets/${parts.join("/")}` : null;
      return fail("Hugging Face sources look like hf://datasets/<org>/<name>, optionally followed by /<config> and /<split>.", guess);
    }
    const rest = parts.slice(1);
    if (rest.length < 2 || rest.length > 4) return fail("Name the dataset as hf://datasets/<org>/<name>[/<config>][/<split>].");
    const bad = rest.find((p) => !SEGMENT.test(p));
    if (bad !== undefined) return fail(`"${bad}" is not a valid part of a Hugging Face dataset name (letters, digits, ".", "_" and "-").`);
    out.format = "parquet";
    out.notes.push("The workers read the dataset's Parquet files from the Hugging Face Hub (with the backend's HF_TOKEN for gated or private datasets).");
    out.ok = true;
    return out;
  }
  if (scheme === "path") {
    out.kind = "path";
    const p = source.slice(5);
    if (!p.startsWith("/")) return fail("path: needs an absolute path on the workers' shared storage, for example path:/mnt/datasets/tickets/.");
    if (p.includes("\\")) return fail("Use / in paths.");
    if (p.split("/").some((seg) => seg === "..")) return fail("The path must not contain .. segments.");
    out.notes.push("The workers read this path on their shared storage. The backend accepts only paths under one of its FRACTION_DATASET_ROOTS "
      + "(none by default).");
    if (p.endsWith("/")) out.notes.push("A folder: every data file in it is read, as shards of one dataset.");
    Object.assign(out, formatFromName(p));
    out.ok = true;
    return out;
  }
  if (scheme && OTHER_SCHEMES[scheme]) return fail(`${scheme}:// links cannot be read directly: use ${OTHER_SCHEMES[scheme]}.`);
  if (source.startsWith("/")) return fail("For a path on the workers' shared storage, write path: in front of it.", `path:${source}`);
  return fail("Use a link that starts with https://, hf://datasets/ or path:/.");
}

// The profile view's input for a dataset version: its profile plus the version fields (GET /projects/{pid}/dataset has this shape).
export function versionProfile(v) {
  if (!v) return null;
  const p = v.profile || {};
  return { ...p, id: v.id, version: v.version, source: v.source, storage: v.storage, status: v.status, error: v.error ?? null,
    format: p.format || v.format, bytes: p.bytes ?? v.bytes ?? null, rows: p.rows ?? v.rows ?? null, fingerprint: p.fingerprint ?? v.fingerprint ?? null,
    filename: p.filename || sourceName(v.source), uploaded_at: p.uploaded_at || v.created_at, uploaded_by: p.uploaded_by || v.created_by };
}

export function newestReady(versions) {
  return (versions || []).filter((v) => v && v.status === "ready").sort((a, b) => (b.version || 0) - (a.version || 0))[0] || null;
}

export function isImporting(versions) {
  return (versions || []).some((v) => v && v.status === "importing");
}
