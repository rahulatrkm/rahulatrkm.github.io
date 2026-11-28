// Saved settings. The backend connection (URL and API key) is kept for this tab only
// (sessionStorage) unless the user ticks "remember on this device" (localStorage). The theme is
// not sensitive and is always kept in localStorage.

const CONNECTION_KEY = "fraction.dashboard.connection";
const THEME_KEY = "fraction.dashboard.theme";
// Unfinished resumable uploads (upload ids, file names and sizes; no data, no keys), kept like the connection.
export const UPLOADS_KEY = "fraction.dashboard.uploads";

function store(kind) {
  try {
    const s = kind === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    if (!s) return null;
    const probe = "__fraction_probe__";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function loadConnection() {
  for (const [kind, remember] of [["session", false], ["local", true]]) {
    const s = store(kind);
    if (!s) continue;
    try {
      const v = JSON.parse(s.getItem(CONNECTION_KEY) || "null");
      if (v && typeof v.url === "string") return { url: v.url, apiKey: typeof v.apiKey === "string" ? v.apiKey : "", remember };
    } catch {
      s.removeItem(CONNECTION_KEY);
    }
  }
  return null;
}

export function saveConnection({ url, apiKey, remember }) {
  const value = JSON.stringify({ url, apiKey: apiKey || "" });
  const keep = store(remember ? "local" : "session");
  const other = store(remember ? "session" : "local");
  if (other) other.removeItem(CONNECTION_KEY);
  if (keep) keep.setItem(CONNECTION_KEY, value);
  return Boolean(keep);
}

export function clearConnection() {
  for (const kind of ["session", "local"]) {
    store(kind)?.removeItem(CONNECTION_KEY);
    store(kind)?.removeItem(UPLOADS_KEY);
  }
}

// Where unfinished uploads are remembered: this tab (sessionStorage) unless the connection is remembered on this device.
export function uploadSessionStorage(remember = false) {
  return store(remember ? "local" : "session");
}

export function loadTheme() {
  const v = store("local")?.getItem(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function saveTheme(theme) {
  const s = store("local");
  if (!s) return;
  if (theme === "light" || theme === "dark") s.setItem(THEME_KEY, theme);
  else s.removeItem(THEME_KEY);
}
