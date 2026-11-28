// fraction-ml config generator (pure) and the platform API's "Config checks" (docs/PLATFORM_API.md).
//
// generateConfig() mirrors what `fraction-ml init` writes (src/fraction_ml/scaffold.py render_config) for a
// dataset profile, a chosen model and method, frontier models and quality gates. The result passes
// `fraction-ml config validate` and the API checks (tests/test_dashboard_config.py runs both).

import { parseYamlDetailed, lineForPath } from "./yaml.js";

export const ALLOWED_PROVIDER_HOSTS = ["api.openai.com", "*.openai.azure.com", "*.services.ai.azure.com", "models.github.ai"];
export const ALLOWED_SECRET_ENVS = ["OPENAI_API_KEY", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "GITHUB_TOKEN"];
// The worker owns every output path: data.path, run.dir and each key named out_dir, output_dir or cache_dir at any depth.
export const WORKER_PATHS = ["data.path", "run.dir"];
export const WORKER_OUTPUT_KEYS = ["out_dir", "output_dir", "cache_dir"];
// A mapping with any of these keys, at any depth, is a provider (benchmark model, labelling teacher, data generator...).
export const PROVIDER_KEYS = ["base_url", "base_url_env", "api_key_env", "api_key"];
export const MAX_CONFIG_BYTES = 256 * 1024;
export const METHODS = ["lora", "qlora", "full"];

// Providers a frontier entry can call (OpenAI-compatible endpoints on the allowed hosts).
export const PROVIDERS = {
  openai: { label: "OpenAI", base_url: "https://api.openai.com/v1", api_key_env: "OPENAI_API_KEY" },
  azure: { label: "Azure OpenAI / AI Foundry (endpoint from AZURE_OPENAI_ENDPOINT)", base_url_env: "AZURE_OPENAI_ENDPOINT",
    api_key_env: "AZURE_OPENAI_API_KEY", azure: true },
  github: { label: "GitHub Models", base_url: "https://models.github.ai/inference", api_key_env: "GITHUB_TOKEN" },
};

// fraction_ml.scaffold.PROMPT_TEMPLATE
export const PROMPT_TEMPLATE = `You are a careful content classifier.

Task:
{{ policy }}

Text:
<<<
{{ text }}
>>>

Answer with exactly one of: {{ labels_str }}.
`;

export const GATE_KEYS = {
  min_max_f1: { label: "Minimum max F1", min: 0, max: 1 },
  min_macro_f1: { label: "Minimum macro F1", min: 0, max: 1 },
  min_pr_auc: { label: "Minimum PR-AUC", min: 0, max: 1 },
  min_accuracy: { label: "Minimum accuracy", min: 0, max: 1 },
  max_error_rate: { label: "Maximum error rate", min: 0, max: 1 },
  max_p95_ms: { label: "Maximum p95 latency (ms)", min: 0, exclusiveMin: true },
  max_p99_ms: { label: "Maximum p99 latency (ms)", min: 0, exclusiveMin: true },
  max_cost_per_1m: { label: "Maximum cost per 1M requests (USD)", min: 0 },
};

export class ConfigInputError extends Error {}

// fraction_ml.utils.slugify
export function slugify(text, fallback = "project") {
  const s = String(text ?? "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  return s || fallback;
}

// fraction_ml.data._guess_positive
export function guessPositive(labels) {
  for (const c of ["True", "true", "1", "yes", "Yes", "positive", "violation", "spam"]) if (labels.includes(c)) return c;
  return labels[labels.length - 1];
}

// fraction_ml.scaffold.default_verbalizer
export function defaultVerbalizer(labels) {
  const low = new Set(labels.map((x) => String(x).toLowerCase()));
  if (low.size === 2 && low.has("0") && low.has("1")) return Object.fromEntries(labels.map((x) => [x, x === "1" ? "Yes" : "No"]));
  return Object.fromEntries(labels.map((x) => [x, x]));
}

// fraction_ml.scaffold: 3 epochs under 2,000 examples, 2 under 20,000, else 1.
export function defaultEpochs(n) {
  return n < 2000 ? 3 : n < 20000 ? 2 : 1;
}

// fraction_ml.scaffold._avg_tokens: ~4 characters per token for the text and policy, plus the template.
export function promptTokens(profile, policy = "") {
  const text = Number(profile?.avg_tokens) || 0;
  return Math.round(text + String(policy || "").length / 4 + 60);
}

export function labelledRows(profile) {
  if (!profile) return 0;
  if (Number.isFinite(profile.usable_rows)) return profile.usable_rows;
  return (profile.labels || []).reduce((a, l) => a + (Number(l.count) || 0), 0) || Number(profile.rows) || 0;
}

// ----------------------------------------------------------------------------- YAML emitting
const NON_PRINTABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u0084\u0086-\u009f]/g;

// `${NAME}` and `$$` in string values are interpolated by fraction-ml; keep user text literal.
function escapeEnv(s) {
  return String(s).replace(/\$(?=[{$])/g, "$$$$");
}

// A double-quoted YAML scalar (JSON string syntax, which PyYAML reads the same way).
export function yamlStr(s) {
  return JSON.stringify(escapeEnv(s)).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function yamlKey(s) {
  return JSON.stringify(String(s)).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// A YAML 1.1 number: integers stay integers; floats always have a dot (PyYAML reads "1e-07" as a string).
export function yamlNum(x) {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new ConfigInputError(`not a number: ${x}`);
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  const s = String(x);
  if (!/e/i.test(s)) return s.includes(".") ? s : `${s}.0`;
  const [m, e] = x.toExponential().split("e");
  return `${m.includes(".") ? m : `${m}.0`}e${e.startsWith("-") ? "-" : "+"}${e.replace(/^[+-]/, "").padStart(2, "0")}`;
}

function blockLines(text, indent) {
  const clean = String(text).replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n").replace(NON_PRINTABLE, "").replace(/^\s+|\s+$/g, "");
  return clean.split("\n").map((ln) => (ln.trim() === "" ? "" : `${" ".repeat(indent)}${escapeEnv(ln.replace(/\s+$/, ""))}`));
}

// Where the generated config expects the data file (relative; the worker replaces it).
export function datasetPath(filename, format) {
  return `data/${safeFilename(filename, format)}`;
}

function safeFilename(name, format) {
  const ext = { csv: ".csv", tsv: ".tsv", jsonl: ".jsonl", json: ".json", parquet: ".parquet" }[format] || "";
  // fraction-ml reads the format from the last extension, so a compressed source (tickets.csv.gz) gets the plain name.
  let base = String(name || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").replace(/\.(gz|bz2|xz|zst)$/i, "");
  if (!base) base = `dataset${ext || ".csv"}`;
  const hasExt = format === "parquet" ? /\.(parquet|pq)$/i.test(base) : base.toLowerCase().endsWith(ext);
  if (ext && !hasExt) base += ext;
  return base.slice(-120);
}

function frontierEntryLines(f, i) {
  const name = f.name || `frontier-${i + 1}`;
  if (f.type === "mock") {
    return [`  - name: ${yamlStr(name)}             # simulated (no keys, no network): a dry run of the report`, "    type: mock",
      ...(f.enabled === false ? ["    enabled: false"] : [])];
  }
  const provider = PROVIDERS[f.provider] || null;
  const baseUrl = f.base_url ?? provider?.base_url ?? null;
  const baseUrlEnv = baseUrl ? null : f.base_url_env ?? provider?.base_url_env ?? null;
  const keyEnv = f.api_key_env ?? provider?.api_key_env ?? "OPENAI_API_KEY";
  const out = [`  - name: ${yamlStr(name)}`, "    type: openai"];
  if (f.enabled === false) out.push("    enabled: false");
  out.push(`    model: ${yamlStr(f.model || name)}             # the API model or Azure deployment name`);
  if (baseUrl) out.push(`    base_url: ${yamlStr(baseUrl)}`);
  if (baseUrlEnv) out.push(`    base_url_env: ${baseUrlEnv}`);
  out.push(`    api_key_env: ${keyEnv}            # the worker reads the key from this environment variable`);
  if (f.azure ?? provider?.azure) out.push("    azure: true");
  const p = f.pricing || {};
  const price = [["input_price_per_1m", p.input], ["cached_input_price_per_1m", p.cached_input], ["output_price_per_1m", p.output]]
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (price.length) out.push(`    pricing: {${price.map(([k, v]) => `${k}: ${yamlNum(v)}`).join(", ")}}`);
  out.push("    concurrency: 8", "    max_retries: 5");
  return out;
}

// inputs: {name, policy, profile, textCol, labelCol, weightCol, labels, positiveLabel, model, method, epochs,
//          frontier: [{type: "mock"} | {type: "openai", name, model, provider, base_url, base_url_env, api_key_env, pricing}],
//          gates: {min_max_f1: 0.85, ...}, prompt: "inline" | "default", promptTemplate, date, maxInputTokens}
export function generateConfig(inputs) {
  const profile = inputs.profile || {};
  const project = slugify(inputs.name || profile.filename?.replace(/\.[^.]+$/, ""));
  const textCol = inputs.textCol || profile.text_col;
  const labelCol = inputs.labelCol || profile.label_col;
  if (!textCol || !labelCol) throw new ConfigInputError("the text and label columns are needed (from the dataset profile)");
  const balance = [...(profile.labels || [])].sort((a, b) => b.count - a.count);
  let labels = (inputs.labels && inputs.labels.length ? inputs.labels : balance.map((l) => l.label)).map((x) => String(x));
  labels = [...new Set(labels)].sort();
  if (labels.length < 2) throw new ConfigInputError("at least 2 labels are needed");
  const known = new Set(balance.map((l) => String(l.label)));
  const missing = balance.length ? labels.filter((l) => !known.has(l)) : [];
  if (missing.length) throw new ConfigInputError(`labels not in the data: ${missing.join(", ")}`);
  const unlisted = [...known].filter((l) => !labels.includes(l));
  if (unlisted.length) throw new ConfigInputError(`the data has labels that are not listed: ${unlisted.join(", ")} (fraction-ml stops on unknown labels)`);
  let positive = null;
  if (labels.length === 2) {
    positive = inputs.positiveLabel ? String(inputs.positiveLabel) : guessPositive(labels);
    if (!labels.includes(positive)) throw new ConfigInputError(`the positive label ${positive} is not one of ${labels.join(", ")}`);
  }
  const model = String(inputs.model || "").trim();
  if (!model) throw new ConfigInputError("choose a model");
  const method = inputs.method || "lora";
  if (!METHODS.includes(method)) throw new ConfigInputError(`method must be one of ${METHODS.join(", ")}`);
  const n = labelledRows(profile);
  const epochs = Number.isInteger(inputs.epochs) && inputs.epochs > 0 ? inputs.epochs : defaultEpochs(n);
  const policyText = String(inputs.policy || "").trim()
    || (positive ? `Decide whether the text is '${positive}' or not.` : `Classify the text as one of: ${labels.join(", ")}.`);
  const imbalanced = balance.length > 0 && balance[balance.length - 1].share < 0.2;
  const run = `runs/${project}`;
  const date = inputs.date || new Date().toISOString().slice(0, 10);
  const weightCol = inputs.weightCol === undefined ? profile.weight_col || null : inputs.weightCol;
  const promptOverhead = promptTokens({ avg_tokens: profile.token_stats?.p95 ?? profile.avg_tokens }, policyText);
  let maxTokens = inputs.maxInputTokens || 512;
  while (!inputs.maxInputTokens && promptOverhead > maxTokens && maxTokens < 4096) maxTokens *= 2;
  const verb = defaultVerbalizer(labels);
  const promptMode = inputs.prompt === "default" ? "default" : "inline";
  const template = inputs.promptTemplate && String(inputs.promptTemplate).trim() ? String(inputs.promptTemplate) : PROMPT_TEMPLATE;
  const frontier = (inputs.frontier || []).filter(Boolean);
  const names = new Set(["zero-shot", "fine-tuned", "tfidf-baseline"]);
  const entries = frontier.map((f, i) => {
    let name = slugify(f.name || (f.type === "mock" ? "frontier-mock" : f.model), `frontier-${i + 1}`);
    while (names.has(name)) name = `${name}-${i + 1}`;
    names.add(name);
    return { ...f, name };
  });
  const gates = inputs.gates || {};
  const gateLines = Object.keys(GATE_KEYS).filter((k) => typeof gates[k] === "number" && Number.isFinite(gates[k]))
    .map((k) => `  ${k}: ${yamlNum(gates[k])}`);
  if (!gateLines.length) gateLines.push("  min_max_f1: null", "  max_p99_ms: null");
  const firstLine = policyText.split("\n")[0].trim();

  const lines = [
    `# Generated by the Fraction dashboard on ${date}. Check it with \`fraction-ml config validate -c <this file>\`.`,
    "# Paths are relative placeholders: on the platform the worker sets data.path, run.dir and every out_dir,",
    "# output_dir and cache_dir. Locally they are relative to the directory you run fraction-ml from.",
    `project: ${yamlStr(project)}`,
    "seed: 42",
    "",
    "data:",
    `  path: ${yamlStr(datasetPath(inputs.filename || profile.filename, profile.format))}`,
    `  text_column: ${yamlStr(textCol)}`,
    `  label_column: ${yamlStr(labelCol)}`,
    `  weight_column: ${weightCol ? yamlStr(weightCol) : "null"}`,
    `  labels: [${labels.map(yamlStr).join(", ")}]`,
    `  positive_label: ${positive !== null ? yamlStr(positive) : "null"}`,
    "  split: {val: 0.1, test: 0.2, seed: 42}",
    "  pii:",
    "    enabled: true                 # regex scrub before anything else (a floor, not a de-identification guarantee)",
    `    scrubbers: [email, phone, credit_card, ip${inputs.scrubUrls ? ", url" : ""}]`,
    "    custom_patterns: {}           # e.g. {booking_id: \"HM[A-Z0-9]{8}\"}",
    "    hook: null                    # a de-identification hook runs Python code; the platform refuses it unless allowed",
    `  out_dir: ${run}/data`,
    "",
    "task:",
    ...(promptMode === "inline" ? ["  prompt_template: |", ...blockLines(template, 4)] : ["  prompt_template: null          # fraction-ml's built-in prompt"]),
    "  policy: |",
    ...blockLines(policyText, 4),
    `  verbalizer: {${Object.entries(verb).map(([k, v]) => `${yamlKey(k)}: ${yamlStr(v)}`).join(", ")}}`,
    "",
    "model:",
    `  name_or_path: ${yamlStr(model)}`,
    `  max_input_tokens: ${maxTokens}`,
    "  revision: null                  # pin a Hub commit for reproducible runs",
    "",
    "train:",
    `  method: ${method}                    # lora | qlora | full`,
    `  epochs: ${epochs}`,
    "  batch_size: 8",
    "  lr: 2.0e-4",
    `  class_weighting: ${imbalanced ? "balanced" : "none"}`,
    `  eval_every: ${Math.max(50, Math.min(500, Math.floor(n / 40)))}`,
    "  patience: 3",
    `  output_dir: ${run}/ft`,
    "",
    "threshold:",
    "  strategy: max_f1                # or target_precision / target_recall with target: 0.9",
    "",
    "eval:",
    "  batch_size: 16",
    "  latency_samples: 100",
    "",
    "run:",
    `  dir: ${run}`,
    "",
    "benchmark:",
    `  title: ${yamlStr(`${project}: fine-tuned vs zero-shot vs frontier`)}`,
    `  out_dir: ${run}/benchmark`,
    "  max_examples: 2000",
    "  # The fine-tuned model (train.output_dir) and the TF-IDF baseline are added to the benchmark automatically.",
    "  models:",
    "  - name: zero-shot",
    "    type: hf_zero_shot",
    `    model: ${yamlStr(model)}`,
    ...entries.flatMap((f, i) => frontierEntryLines(f, i)),
    "",
    "gate:                             # promotion bar for `fraction-ml gate` / `fraction-ml run` (null = not checked)",
    ...gateLines,
    "",
    "card:",
    `  intended_use: ${yamlStr(`Score texts for: ${firstLine}`)}`,
    "  owners: null",
  ];
  return `${lines.join("\n")}\n`;
}

// ----------------------------------------------------------------------------- platform checks
function hostAllowed(host, allowed) {
  const h = String(host || "").toLowerCase();
  return allowed.some((pat) => {
    const p = pat.trim().toLowerCase();
    if (!p) return false;
    if (p.startsWith("*.")) return h.endsWith(p.slice(1)) && h.length > p.length - 1;
    return h === p;
  });
}

function badPath(s) {
  if (/^[\\/]/.test(s) || /^[A-Za-z]:/.test(s)) return "must be a relative path (not absolute)";
  if (s.startsWith("~")) return "must not start with ~";
  if (s.includes("\\")) return "must not contain \\";
  if (s.split("/").includes("..")) return "must not contain ..";
  return null;
}

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function getPath(obj, dotted) {
  return dotted.split(".").reduce((o, k) => (isMap(o) ? o[k] : undefined), obj);
}

// "train.output_dir", "labelling.teacher.cache_dir", "trials[0].out_dir": a path the worker overwrites.
export function isWorkerPath(path) {
  const key = String(path).split(".").pop();
  return WORKER_PATHS.includes(path) || WORKER_OUTPUT_KEYS.includes(key);
}

function providerProblems(m, path, { allowedHosts, allowedEnvs }) {
  const out = [];
  const field = (k) => (path ? `${path}.${k}` : k);
  if (Object.hasOwn(m, "api_key")) out.push([field("api_key"), "inline API keys are refused (secrets never live in configs): use api_key_env"]);
  for (const k of ["api_key_env", "base_url_env"]) {
    if (m[k] !== undefined && m[k] !== null && !allowedEnvs.includes(String(m[k]))) {
      out.push([field(k), `${m[k]} is not an allowed environment variable (allowed: ${allowedEnvs.join(", ")})`]);
    }
  }
  if (m.base_url !== undefined && m.base_url !== null) {
    let host = null;
    try {
      const u = new URL(String(m.base_url));
      if (u.protocol === "https:" || u.protocol === "http:") host = u.hostname;
    } catch {
      host = null;
    }
    if (!host) out.push([field("base_url"), "must be an http(s) URL"]);
    else if (!hostAllowed(host, allowedHosts)) out.push([field("base_url"), `host ${host} is not allowed (allowed: ${allowedHosts.join(", ")})`]);
  }
  return out;
}

// The API's config checks. Returns {details: [{field, message, line}], warnings: [str], config, summary}.
// details is empty when the config is accepted.
export function checkPlatformConfig(yamlText, { allowedHosts = ALLOWED_PROVIDER_HOSTS, allowedEnvs = ALLOWED_SECRET_ENVS,
  allowPiiHooks = false } = {}) {
  const details = [];
  const warnings = [];
  const text = String(yamlText ?? "");
  const size = new TextEncoder().encode(text).length;
  if (size > MAX_CONFIG_BYTES) {
    return { details: [{ field: "config_yaml", message: `the config is ${Math.ceil(size / 1024)} KB; the limit is 256 KB`, line: null }], warnings, config: null };
  }
  let parsed;
  try {
    parsed = parseYamlDetailed(text);
  } catch (e) {
    return { details: [{ field: "config_yaml", message: `invalid YAML: ${e.message}`, line: e.line || null }], warnings, config: null };
  }
  const cfg = parsed.value;
  const at = (field) => lineForPath(parsed.lines, field);
  const add = (field, message) => details.push({ field, message, line: at(field) });
  if (!isMap(cfg)) {
    add("config_yaml", "the config must be a YAML mapping of sections (data:, task:, model:, train: ...)");
    return { details, warnings, config: null };
  }
  for (const sec of ["data", "task", "model", "train"]) {
    if (!isMap(cfg[sec])) add(sec, cfg[sec] === undefined ? "is required (a mapping)" : "must be a mapping");
  }
  // One pass over every mapping at any depth: worker-owned output paths (check 2), other path-like strings (3), and the
  // providers (5), which are reported after the model and PII checks.
  const providers = [];
  const walk = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((x, i) => walk(x, `${path}[${i}]`));
      return;
    }
    if (!isMap(node)) return;
    if (PROVIDER_KEYS.some((k) => Object.hasOwn(node, k))) providers.push([node, path]);
    for (const [k, v] of Object.entries(node)) {
      const p = path ? `${path}.${k}` : k;
      if (isWorkerPath(p)) {
        if (v !== undefined && v !== null && (typeof v !== "string" || badPath(v))) {
          warnings.push(`${p} is set by the worker; the value in the config is ignored (${typeof v === "string" ? badPath(v) : "not a string"})`);
        }
      } else if (typeof v === "string") {
        const looksLikeFile = k === "prompt_template" && !v.includes("\n") && /\.(?:j2|jinja|jinja2|txt)$/i.test(v.trim());
        if (k === "path" || k === "artifact" || looksLikeFile || p === "model.name_or_path") {
          const why = badPath(v.trim());
          if (why) add(p, why);
        }
      }
      if (v && typeof v === "object") walk(v, p);
    }
  };
  walk(cfg, "");
  const nop = getPath(cfg, "model.name_or_path");
  if (nop !== undefined && nop !== null && typeof nop !== "string") add("model.name_or_path", "must be a string");
  else if (typeof nop === "string" && !badPath(nop.trim()) && !/^(?:\.\/)?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(nop.trim())) {
    add("model.name_or_path", "must look like a Hugging Face id (org/name with letters, digits, . _ -) or a relative path");
  }
  const hook = getPath(cfg, "data.pii.hook");
  if (hook !== undefined && hook !== null && !allowPiiHooks) {
    add("data.pii.hook", "PII hooks import Python code on the worker and are turned off on this platform (FRACTION_ALLOW_PII_HOOKS)");
  }
  for (const [m, path] of providers) {
    for (const [field, message] of providerProblems(m, path, { allowedHosts, allowedEnvs })) add(field, message);
  }
  if (cfg.serve !== undefined) warnings.push("the serve section is ignored by jobs");
  return { details, warnings, config: cfg, summary: configSummary(cfg) };
}

// The config view's summary (docs/PLATFORM_API.md).
export function configSummary(cfg) {
  if (!isMap(cfg)) return null;
  const str = (v) => (v === null || v === undefined ? null : String(v));
  const models = Array.isArray(cfg.benchmark?.models) ? cfg.benchmark.models : [];
  const epochs = cfg.train?.epochs;
  return {
    project: str(cfg.project),
    model: str(cfg.model?.name_or_path),
    method: str(cfg.train?.method),
    labels: Array.isArray(cfg.data?.labels) ? cfg.data.labels.map((x) => String(x)) : [],
    positive_label: str(cfg.data?.positive_label),
    epochs: typeof epochs === "number" ? epochs : null,
    frontier: models.filter((m) => isMap(m) && (m.type === "openai" || m.type === "mock") && m.enabled !== false)
      .map((m) => String(m.name || m.type)),
  };
}

// A frontier entry (for generateConfig) from a bundle frontier model.
export function frontierEntry(f, provider = null) {
  const vendor = String(f?.vendor || "").toLowerCase();
  const prov = provider || (vendor.includes("openai") ? "openai" : "azure");
  const price = f?.price_usd_per_mtok || {};
  return { type: "openai", name: f.id || f.name, model: f.id || f.name, provider: prov,
    pricing: { input: price.input ?? null, cached_input: price.cached_input ?? null, output: price.output ?? null } };
}
