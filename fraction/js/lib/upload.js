// Resumable chunked uploads (docs/PLATFORM_API.md, v1.1):
//   POST /projects/{pid}/uploads {filename, bytes, sha256} -> {upload_id, part_size, parts}
//   PUT /uploads/{uid}/parts/{n} (n from 1)   GET /uploads/{uid} -> {received, bytes_received, complete}
//   POST /uploads/{uid}/complete -> {dataset, job}   DELETE /uploads/{uid}
// Failed parts are retried with backoff. An upload can be paused and resumed in the tab, or resumed after a reload by
// choosing the same file again: the session (ids, file name and size; never data or keys) is kept in Web Storage.

import { Sha256 } from "./profile.js";
import { formatFromName } from "./datasets.js";
import { UPLOADS_KEY } from "./storage.js";

export const CHECKSUM_MAX_BYTES = 1024 ** 3;
export const SESSION_KEY = UPLOADS_KEY;
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const UPLOAD_ACCEPT = ".csv,.tsv,.jsonl,.ndjson,.json,.parquet,.pq,.gz,.bz2,.xz,.zst";
export const ACTIVE_PHASES = ["checking", "starting", "uploading", "completing"];
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export function partCount(bytes, partSize) {
  return Math.max(1, Math.ceil(bytes / partSize));
}

// Byte range [start, end) of part n (numbered from 1).
export function partRange(n, partSize, bytes) {
  const start = (n - 1) * partSize;
  return [start, Math.min(bytes, start + partSize)];
}

export function missingParts(parts, received = []) {
  const got = new Set((received || []).map(Number));
  const out = [];
  for (let n = 1; n <= parts; n++) if (!got.has(n)) out.push(n);
  return out;
}

export function receivedBytes(received, partSize, bytes) {
  let total = 0;
  for (const n of new Set((received || []).map(Number))) {
    const [s, e] = partRange(n, partSize, bytes);
    total += Math.max(0, e - s);
  }
  return total;
}

// null when the file can be uploaded, else a plain reason.
export function uploadProblem(file) {
  if (!file) return "Choose a file first.";
  if (!file.size) return "The file is empty.";
  if (!formatFromName(file.name).format) {
    return "Choose a CSV, TSV, JSONL, JSON or Parquet file (it may be compressed: .gz, .bz2, .xz or .zst).";
  }
  return null;
}

export function sessionKey({ baseUrl, projectId, file }) {
  return [baseUrl, projectId, file.name, file.size, file.lastModified || 0].join("|");
}

// Saved upload sessions in a Web Storage object (or null: nothing is saved).
export function sessionStore(storage, now = () => Date.now()) {
  const read = () => {
    try {
      const v = JSON.parse(storage?.getItem(SESSION_KEY) || "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  };
  const fresh = (all) => Object.fromEntries(Object.entries(all).filter(([, s]) => s && typeof s.upload_id === "string"
    && now() - (Number(s.saved_at) || 0) < SESSION_TTL_MS));
  const write = (all) => {
    try {
      if (Object.keys(all).length) storage?.setItem(SESSION_KEY, JSON.stringify(all));
      else storage?.removeItem(SESSION_KEY);
    } catch {
      // storage full or turned off: the upload still works, it just cannot resume after a reload
    }
  };
  return {
    get: (key) => fresh(read())[key] || null,
    put(key, session) {
      const all = fresh(read());
      all[key] = { ...session, saved_at: now() };
      write(all);
    },
    drop(key) {
      const all = fresh(read());
      delete all[key];
      write(all);
    },
    list: (filter = () => true) => Object.entries(fresh(read())).map(([key, s]) => ({ key, ...s })).filter(filter),
    clear: () => write({}),
  };
}

function abortError() {
  const e = new Error("The upload was paused.");
  e.name = "AbortError";
  return e;
}

const isAbort = (e) => Boolean(e) && e.name === "AbortError";

export function sleep(ms, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(abortError());
    }, { once: true });
  });
}

// SHA-256 of a File or Blob, read in chunks (the contract's optional upload checksum).
export async function fileSha256(blob, { onProgress = null, signal = null, chunkBytes = 4 * 1024 * 1024 } = {}) {
  const h = new Sha256();
  for (let off = 0; off < blob.size; off += chunkBytes) {
    if (signal?.aborted) throw abortError();
    h.update(new Uint8Array(await blob.slice(off, off + chunkBytes).arrayBuffer()));
    if (onProgress) onProgress(Math.min(blob.size, off + chunkBytes), blob.size);
  }
  return h.hex();
}

// One file going to one project. Listeners get the state after every change:
// {phase: ready|checking|starting|uploading|completing|paused|failed|cancelled|done, filename, bytes, sent, checked,
//  parts, partsDone, partSize, uploadId, speedBps, etaS, retrying, error, resumed, result: {dataset, job}|null, note}
export class ResumableUpload {
  constructor({ api, projectId, file, baseUrl = null, sessions = null, concurrency = 3, retries = 5, retryDelayMs = 1000,
    checksumMaxBytes = CHECKSUM_MAX_BYTES, wait = sleep, now = () => Date.now() }) {
    Object.assign(this, { api, projectId, file, sessions, concurrency, retries, retryDelayMs, checksumMaxBytes, wait, now });
    this.key = sessionKey({ baseUrl: baseUrl || api.baseUrl || "", projectId, file });
    this.baseUrl = baseUrl || api.baseUrl || "";
    this.uploadId = null;
    this.partSize = null;
    this.parts = 0;
    this.listeners = new Set();
    this.promise = null;
    this.state = { phase: "ready", projectId, filename: file.name, bytes: file.size, sent: 0, checked: 0, parts: 0, partsDone: 0, partSize: null,
      uploadId: null, speedBps: null, etaS: null, retrying: null, error: null, resumed: false, result: null, note: null };
  }

  get active() {
    return ACTIVE_PHASES.includes(this.state.phase);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(changes) {
    Object.assign(this.state, changes);
    for (const fn of [...this.listeners]) {
      try {
        fn(this.state);
      } catch {
        // a listener's problem must not stop the upload
      }
    }
  }

  savedSession() {
    return this.sessions ? this.sessions.get(this.key) : null;
  }

  start() {
    if (!this.active) this.promise = this.run();
    return this.promise;
  }

  pause() {
    if (this.active) this.abort?.abort();
  }

  async cancel() {
    this.cancelled = true;
    this.abort?.abort();
    if (this.promise) await this.promise;
    const uid = this.uploadId || this.savedSession()?.upload_id || null;
    this.sessions?.drop(this.key);
    this.emit({ phase: "cancelled", retrying: null, speedBps: null, etaS: null });
    if (uid) {
      try {
        await this.api.deleteUpload(uid);
      } catch (e) {
        if (e && e.status !== 404) this.emit({ error: e });
      }
    }
  }

  async run() {
    this.abort = new AbortController();
    this.fatal = null;
    this.cancelled = false;
    const signal = this.abort.signal;
    this.emit({ error: null, retrying: null, note: null });
    try {
      const received = await this.prepare(signal);
      if (received === null) return null;
      await this.sendParts(received, signal);
      return await this.complete(signal);
    } catch (e) {
      const err = this.fatal || e;
      if (this.cancelled) return null;
      if (isAbort(err) || (signal.aborted && !this.fatal)) {
        this.emit({ phase: "paused", retrying: null, speedBps: null, etaS: null });
        return null;
      }
      this.emit({ phase: "failed", error: err, retrying: null, speedBps: null, etaS: null });
      return null;
    }
  }

  // Finds the upload to continue (this tab, or a session saved before a reload), or creates one. Returns the received parts.
  async prepare(signal) {
    const saved = this.uploadId ? { upload_id: this.uploadId, part_size: this.partSize, parts: this.parts } : this.savedSession();
    if (saved) {
      this.emit({ phase: "starting" });
      try {
        const st = await this.api.getUpload(saved.upload_id, { signal });
        if (st.complete) {
          this.sessions?.drop(this.key);
          this.emit({ phase: "done", sent: this.file.size, note: "This upload had already been completed: its dataset version is on the project page." });
          return null;
        }
        if (Number(st.bytes) === this.file.size) {
          const resumed = !this.uploadId;
          this.uploadId = saved.upload_id;
          this.partSize = Number(saved.part_size);
          this.parts = Number(saved.parts) || partCount(this.file.size, this.partSize);
          this.emit({ uploadId: this.uploadId, partSize: this.partSize, parts: this.parts, resumed: this.state.resumed || resumed });
          return st.received || [];
        }
      } catch (e) {
        if (!e || e.status !== 404) throw e;
      }
      this.sessions?.drop(this.key);
      this.uploadId = null;
    }
    let sha256 = null;
    if (this.file.size <= this.checksumMaxBytes) {
      this.emit({ phase: "checking", checked: 0 });
      sha256 = await fileSha256(this.file, { signal, onProgress: (done) => this.emit({ checked: done }) });
    }
    this.emit({ phase: "starting" });
    const r = await this.withRetry(() => this.api.createUpload(this.projectId, { filename: this.file.name, bytes: this.file.size, sha256 }, { signal }), signal);
    this.uploadId = r.upload_id;
    this.partSize = Number(r.part_size);
    this.parts = Number(r.parts) || partCount(this.file.size, this.partSize);
    this.sessions?.put(this.key, { upload_id: this.uploadId, part_size: this.partSize, parts: this.parts, project_id: this.projectId, base_url: this.baseUrl,
      filename: this.file.name, bytes: this.file.size, last_modified: this.file.lastModified || 0, checksum: Boolean(sha256) });
    this.emit({ uploadId: this.uploadId, partSize: this.partSize, parts: this.parts });
    return [];
  }

  async sendParts(received, signal) {
    const todo = missingParts(this.parts, received);
    let sent = receivedBytes(received, this.partSize, this.file.size);
    let done = this.parts - todo.length;
    this.emit({ phase: "uploading", sent, partsDone: done });
    const t0 = this.now();
    let sentNow = 0;
    const queue = [...todo];
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        const n = queue.shift();
        const [s, e] = partRange(n, this.partSize, this.file.size);
        try {
          await this.withRetry(() => this.api.uploadPart(this.uploadId, n, this.file.slice(s, e), { signal }), signal, n);
        } catch (err) {
          if (!isAbort(err) && !this.fatal) {
            this.fatal = err;
            this.abort.abort();
          }
          throw err;
        }
        sent += e - s;
        sentNow += e - s;
        done += 1;
        const secs = (this.now() - t0) / 1000;
        const speed = secs >= 0.5 ? sentNow / secs : null;
        this.emit({ sent, partsDone: done, speedBps: speed, etaS: speed ? (this.file.size - sent) / speed : null, retrying: null });
      }
      if (signal.aborted) throw abortError();
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(this.concurrency, todo.length)) }, worker));
  }

  async complete(signal) {
    this.emit({ phase: "completing", retrying: null, speedBps: null, etaS: null });
    let result;
    try {
      result = await this.api.completeUpload(this.uploadId, { signal });
    } catch (e) {
      // The backend is missing parts (for example one was lost): send them again, once.
      if (e && e.status === 409 && !this.rechecked) {
        this.rechecked = true;
        const st = await this.api.getUpload(this.uploadId, { signal });
        if (missingParts(this.parts, st.received).length) {
          await this.sendParts(st.received || [], signal);
          return this.complete(signal);
        }
      }
      throw e;
    }
    this.sessions?.drop(this.key);
    this.emit({ phase: "done", sent: this.file.size, partsDone: this.parts, result });
    return result;
  }

  // Network errors, 408, 425, 429 and 5xx are retried with exponential backoff (1 s, 2 s, 4 s ... at most 30 s).
  async withRetry(fn, signal, part = null) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (isAbort(e) || signal.aborted) throw e;
        const transient = Boolean(e && (e.network || RETRY_STATUS.has(e.status)));
        if (!transient || attempt >= this.retries) throw e;
        const ms = Math.min(30000, this.retryDelayMs * 2 ** attempt);
        this.emit({ retrying: { part, attempt: attempt + 1, of: this.retries, seconds: Math.max(1, Math.round(ms / 1000)), message: e.message } });
        await this.wait(ms, signal);
      }
    }
  }
}
