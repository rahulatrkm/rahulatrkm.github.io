// A small YAML reader for fraction-ml configs: block mappings and sequences, flow [..] and {..},
// plain / single- / double-quoted scalars, literal (|) and folded (>) block scalars, comments.
// Plain scalars resolve like PyYAML (YAML 1.1: yes/no/on/off are booleans, floats need a dot),
// so what this reads matches what fraction-ml reads. Anchors, aliases and tags are not supported.
//
// parseYaml(text) -> value; parseYamlDetailed(text) -> {value, lines: Map(path -> line), types: Map(path -> type)}
// Paths use fraction-ml's validator style: "data.labels", "benchmark.models[0].base_url".

export class YamlError extends Error {
  constructor(message, line = null) {
    super(line ? `line ${line}: ${message}` : message);
    this.line = line;
    this.reason = message;
  }
}

const NULL_RE = /^(?:~|null|Null|NULL|)$/;
const BOOL_TRUE = new Set(["yes", "Yes", "YES", "true", "True", "TRUE", "on", "On", "ON"]);
const BOOL_FALSE = new Set(["no", "No", "NO", "false", "False", "FALSE", "off", "Off", "OFF"]);
const INT_RE = /^[-+]?(?:0|[1-9][0-9_]*)$/;
const INT_OTHER_RE = /^[-+]?(?:0b[01_]+|0x[0-9a-fA-F_]+|0[0-7_]+)$/;
const FLOAT_RE = /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|[-+]?\.[0-9_]+(?:[eE][-+][0-9]+)?)$/;
const INF_RE = /^[-+]?\.(?:inf|Inf|INF)$/;
const NAN_RE = /^\.(?:nan|NaN|NAN)$/;

// [value, type] of a plain scalar.
export function resolvePlain(s) {
  if (NULL_RE.test(s)) return [null, "null"];
  if (BOOL_TRUE.has(s)) return [true, "bool"];
  if (BOOL_FALSE.has(s)) return [false, "bool"];
  if (INT_RE.test(s)) return [Number(s.replace(/_/g, "")), "int"];
  if (INT_OTHER_RE.test(s)) {
    const neg = s.startsWith("-");
    const t = s.replace(/^[-+]/, "").replace(/_/g, "");
    const v = t.startsWith("0b") ? parseInt(t.slice(2), 2) : t.startsWith("0x") ? parseInt(t.slice(2), 16) : parseInt(t, 8);
    return [neg ? -v : v, "int"];
  }
  if (FLOAT_RE.test(s)) return [Number(s.replace(/_/g, "")), "float"];
  if (INF_RE.test(s)) return [s.startsWith("-") ? -Infinity : Infinity, "float"];
  if (NAN_RE.test(s)) return [NaN, "float"];
  return [s, "str"];
}

// True when a plain string would be read back as something else (or is not a safe plain scalar).
export function needsQuotes(s) {
  return resolvePlain(s)[1] !== "str" || !/^[A-Za-z0-9_./][A-Za-z0-9_./ -]*$/.test(s) || /\s$/.test(s) || /: |\s#/.test(s);
}

const DQ_ESCAPES = { "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b", " ": " ", '"': '"',
  "/": "/", "\\": "\\", N: "\u0085", _: "\u00a0", L: "\u2028", P: "\u2029" };

class Parser {
  constructor(text) {
    const src = String(text).replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
    this.lines = src.map((raw, i) => {
      const m = /^( *)(.*)$/.exec(raw);
      const indent = m[1].length;
      const content = m[2];
      const blank = content.trim() === "" || content.trimStart().startsWith("#");
      // A tab is fine inside a block scalar's text; only a structural line may not be indented with one.
      return { no: i + 1, raw, indent, content, blank, tab: !blank && /^\t/.test(content) };
    });
    this.i = 0;
    this.lineOf = new Map();
    this.typeOf = new Map();
  }

  peek() {
    while (this.i < this.lines.length) {
      const l = this.lines[this.i];
      if (l.blank) {
        this.i += 1;
        continue;
      }
      if (l.indent === 0 && /^(?:---|\.\.\.)(?:\s|$)/.test(l.content)) {
        if (l.content.startsWith("---") && this.started) throw new YamlError("only one YAML document is supported", l.no);
        this.i += 1;
        if (l.content.startsWith("---") && l.content.slice(3).trim() && !l.content.slice(3).trim().startsWith("#")) {
          throw new YamlError("content after --- is not supported", l.no);
        }
        continue;
      }
      if (l.tab) throw new YamlError("tabs are not allowed for indentation", l.no);
      return l;
    }
    return null;
  }

  parseDocument() {
    const first = this.peek();
    this.started = true;
    if (!first) return null;
    const v = this.parseNode(first.indent, "");
    const extra = this.peek();
    if (extra) throw new YamlError("unexpected content (check the indentation)", extra.no);
    return v;
  }

  parseNode(indent, path) {
    const l = this.peek();
    if (isSeqItem(l.content)) return this.parseSequence(l.indent, path);
    if (mappingKey(l.content, l.no)) return this.parseMapping(l.indent, path);
    this.i += 1;
    return this.inlineValue(l.content, l, indent - 1, path);
  }

  parseMapping(indent, path) {
    const out = {};
    for (;;) {
      const l = this.peek();
      if (!l || l.indent < indent) break;
      if (l.indent > indent) throw new YamlError("unexpected indentation", l.no);
      const mk = mappingKey(l.content, l.no);
      if (!mk) {
        if (isSeqItem(l.content)) break;
        throw new YamlError("expected 'key: value'", l.no);
      }
      const p = path ? `${path}.${mk.key}` : mk.key;
      this.lineOf.set(p, l.no);
      this.i += 1;
      out[mk.key] = this.valueAfter(mk.rest, l, indent, p, true);
    }
    return out;
  }

  parseSequence(indent, path) {
    const out = [];
    for (;;) {
      const l = this.peek();
      if (!l || l.indent < indent) break;
      if (l.indent > indent) throw new YamlError("unexpected indentation", l.no);
      if (!isSeqItem(l.content)) break;
      const p = `${path}[${out.length}]`;
      this.lineOf.set(p, l.no);
      const after = l.content.slice(1);
      const body = after.trimStart();
      if (body === "" || body.startsWith("#")) {
        this.i += 1;
        const next = this.peek();
        out.push(next && next.indent > indent ? this.parseNode(next.indent, p) : this.setType(p, null, "null"));
        continue;
      }
      const col = indent + 1 + (after.length - body.length);
      if (isSeqItem(body) || mappingKey(body, l.no)) {
        // Re-read the rest of this line as the first line of a nested block at its column.
        this.lines[this.i] = { ...l, indent: col, content: body };
        out.push(this.parseNode(col, p));
        continue;
      }
      this.i += 1;
      out.push(this.inlineValue(body, l, indent, p));
    }
    return out;
  }

  valueAfter(rest, l, indent, path, inMapping) {
    const v = rest.trim();
    if (v === "" || v.startsWith("#")) {
      const next = this.peek();
      if (next && next.indent > indent) return this.parseNode(next.indent, path);
      if (inMapping && next && next.indent === indent && isSeqItem(next.content)) return this.parseSequence(indent, path);
      return this.setType(path, null, "null");
    }
    return this.inlineValue(v, l, indent, path);
  }

  setType(path, value, type) {
    this.typeOf.set(path, type);
    return value;
  }

  inlineValue(text, l, parentIndent, path) {
    const v = text.trim();
    const c = v[0];
    if (c === "&" || c === "*" || c === "!") throw new YamlError("anchors, aliases and tags are not supported", l.no);
    if (c === "|" || c === ">") return this.setType(path, this.blockScalar(v, l, parentIndent), "str");
    if (c === "[" || c === "{") {
      let src = v;
      while (!flowClosed(src)) {
        if (this.i >= this.lines.length) throw new YamlError(`unclosed ${c === "[" ? "[" : "{"}`, l.no);
        src += ` ${this.lines[this.i].content.trim()}`;
        this.i += 1;
      }
      const fp = new FlowParser(src, l.no, path, this);
      const value = fp.value();
      fp.end();
      return value;
    }
    if (c === '"' || c === "'") {
      let src = v;
      for (;;) {
        const end = quotedEnd(src, 0);
        if (end >= 0) {
          const tail = src.slice(end + 1).trim();
          if (tail && !tail.startsWith("#")) throw new YamlError("unexpected text after a quoted value", l.no);
          return this.setType(path, unquote(src.slice(0, end + 1), l.no), "str");
        }
        if (this.i >= this.lines.length) throw new YamlError("unclosed quoted value", l.no);
        const next = this.lines[this.i];
        src += next.content.trim() === "" ? "\n" : ` ${next.content.trim()}`;
        this.i += 1;
      }
    }
    let s = stripComment(v);
    if (/:(?:\s|$)/.test(s)) throw new YamlError("a ': ' inside a value is not allowed here: put the value in quotes", l.no);
    // A plain scalar may continue on more-indented lines (folded with spaces).
    for (;;) {
      if (this.i >= this.lines.length) break;
      const next = this.lines[this.i];
      if (next.blank || next.indent <= parentIndent) break;
      if (isSeqItem(next.content) || mappingKey(next.content, next.no)) break;
      s += ` ${stripComment(next.content.trim())}`;
      this.i += 1;
    }
    const [value, type] = resolvePlain(s.trim());
    return this.setType(path, value, type);
  }

  blockScalar(header, l, parentIndent) {
    const m = /^([|>])([1-9]?)([+-]?)([1-9]?)\s*(?:#.*)?$/.exec(header);
    if (!m) throw new YamlError(`bad block scalar header ${JSON.stringify(header)}`, l.no);
    const folded = m[1] === ">";
    const chomp = m[3] || "";
    const explicit = Number(m[2] || m[4] || 0);
    const body = [];
    let blockIndent = explicit ? parentIndent + explicit : null;
    while (this.i < this.lines.length) {
      const line = this.lines[this.i];
      if (line.raw.trim() === "") {
        body.push("");
        this.i += 1;
        continue;
      }
      const ind = line.raw.length - line.raw.trimStart().length;
      if (ind <= Math.max(parentIndent, -1)) break;
      if (blockIndent === null) blockIndent = ind;
      if (ind < blockIndent) throw new YamlError("bad indentation inside a block scalar", line.no);
      body.push(line.raw.slice(blockIndent));
      this.i += 1;
    }
    let end = body.length;
    while (end > 0 && body[end - 1] === "") end -= 1;
    const trailing = body.length - end;
    const lines = body.slice(0, end);
    let text;
    if (!folded) text = lines.join("\n");
    else {
      // Folding: a single line break becomes a space; each blank line becomes one newline; breaks
      // around more-indented lines are kept.
      text = lines.length ? lines[0] : "";
      let blanks = 0;
      let prev = text;
      for (let k = 1; k < lines.length; k++) {
        const cur = lines[k];
        if (cur === "") {
          blanks += 1;
          continue;
        }
        const keep = /^\s/.test(cur) || /^\s/.test(prev);
        text += blanks === 0 ? (keep ? `\n${cur}` : ` ${cur}`) : "\n".repeat(keep ? blanks + 1 : blanks) + cur;
        blanks = 0;
        prev = cur;
      }
    }
    if (!lines.length) return chomp === "+" ? "\n".repeat(trailing) : "";
    if (chomp === "-") return text;
    if (chomp === "+") return `${text}\n${"\n".repeat(trailing)}`;
    return `${text}\n`;
  }
}

function isSeqItem(content) {
  return content === "-" || content.startsWith("- ") || content.startsWith("-\t");
}

function quotedEnd(s, start) {
  const q = s[start];
  for (let i = start + 1; i < s.length; i++) {
    if (q === '"' && s[i] === "\\") {
      i += 1;
      continue;
    }
    if (s[i] === q) {
      if (q === "'" && s[i + 1] === "'") {
        i += 1;
        continue;
      }
      return i;
    }
  }
  return -1;
}

function unquote(s, line) {
  if (s[0] === "'") return s.slice(1, -1).replace(/''/g, "'");
  let out = "";
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const e = body[i + 1];
    i += 1;
    if (e in DQ_ESCAPES) out += DQ_ESCAPES[e];
    else if (e === "x" || e === "u" || e === "U") {
      const n = e === "x" ? 2 : e === "u" ? 4 : 8;
      const hex = body.slice(i + 1, i + 1 + n);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) throw new YamlError(`bad escape \\${e}${hex}`, line);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += n;
    } else throw new YamlError(`unknown escape \\${e}`, line);
  }
  return out;
}

function stripComment(s) {
  const m = /(^|\s)#/.exec(s);
  return (m ? s.slice(0, m.index) : s).trimEnd();
}

// {key, rest} when the line is "key: value" / "key:" (plain or quoted key), else null.
function mappingKey(content, line) {
  if (!content || content[0] === "[" || content[0] === "{" || content[0] === "#" || isSeqItem(content)) return null;
  if (content[0] === '"' || content[0] === "'") {
    const end = quotedEnd(content, 0);
    if (end < 0) return null;
    const after = content.slice(end + 1);
    const m = /^\s*:(?:\s|$)/.exec(after);
    if (!m) return null;
    return { key: unquote(content.slice(0, end + 1), line), rest: after.slice(m[0].length) };
  }
  const m = /:(?:\s|$)/.exec(content);
  if (!m) return null;
  const key = content.slice(0, m.index).trim();
  if (!key || /\s#/.test(` ${key}`)) return null;
  if (key[0] === "|" || key[0] === ">" || key[0] === "&" || key[0] === "*" || key[0] === "!") return null;
  return { key, rest: content.slice(m.index + 1) };
}

function flowClosed(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const end = quotedEnd(s, i);
      if (end < 0) return false;
      i = end;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) break;
    else if (c === "[" || c === "{") depth += 1;
    else if (c === "]" || c === "}") depth -= 1;
  }
  return depth <= 0;
}

class FlowParser {
  constructor(s, line, path, owner) {
    this.s = s;
    this.p = 0;
    this.line = line;
    this.path = path;
    this.owner = owner;
  }

  ws() {
    while (this.p < this.s.length && /\s/.test(this.s[this.p])) this.p += 1;
  }

  err(msg) {
    return new YamlError(msg, this.line);
  }

  value(path = this.path) {
    this.ws();
    const c = this.s[this.p];
    if (c === "[") return this.seq(path);
    if (c === "{") return this.map(path);
    if (c === '"' || c === "'") {
      const end = quotedEnd(this.s, this.p);
      if (end < 0) throw this.err("unclosed quoted value");
      const v = unquote(this.s.slice(this.p, end + 1), this.line);
      this.p = end + 1;
      return this.owner.setType(path, v, "str");
    }
    if (c === "&" || c === "*" || c === "!") throw this.err("anchors, aliases and tags are not supported");
    const start = this.p;
    while (this.p < this.s.length) {
      const ch = this.s[this.p];
      if (ch === "," || ch === "]" || ch === "}") break;
      if (ch === ":" && (this.p + 1 >= this.s.length || /[\s,\]}]/.test(this.s[this.p + 1]))) break;
      if (ch === "#" && /\s/.test(this.s[this.p - 1] || "")) throw this.err("a comment inside [...] or {...} is not supported");
      this.p += 1;
    }
    const [v, type] = resolvePlain(this.s.slice(start, this.p).trim());
    return this.owner.setType(path, v, type);
  }

  seq(path) {
    this.p += 1;
    const out = [];
    for (;;) {
      this.ws();
      if (this.s[this.p] === "]") {
        this.p += 1;
        return out;
      }
      if (this.p >= this.s.length) throw this.err("unclosed [");
      const p = `${path}[${out.length}]`;
      this.owner.lineOf.set(p, this.line);
      out.push(this.value(p));
      this.ws();
      if (this.s[this.p] === ",") this.p += 1;
      else if (this.s[this.p] !== "]") throw this.err("expected , or ] in a [...] list");
    }
  }

  map(path) {
    this.p += 1;
    const out = {};
    for (;;) {
      this.ws();
      if (this.s[this.p] === "}") {
        this.p += 1;
        return out;
      }
      if (this.p >= this.s.length) throw this.err("unclosed {");
      const key = this.value(`${path}.?`);
      this.owner.typeOf.delete(`${path}.?`);
      if (key === null || typeof key === "object") throw this.err("bad key in a {...} mapping");
      const k = String(key);
      const p = path ? `${path}.${k}` : k;
      this.owner.lineOf.set(p, this.line);
      this.ws();
      if (this.s[this.p] === ":") {
        this.p += 1;
        out[k] = this.value(p);
      } else out[k] = this.owner.setType(p, null, "null");
      this.ws();
      if (this.s[this.p] === ",") this.p += 1;
      else if (this.s[this.p] !== "}") throw this.err("expected , or } in a {...} mapping");
    }
  }

  end() {
    this.ws();
    const rest = this.s.slice(this.p).trim();
    if (rest && !rest.startsWith("#")) throw this.err("unexpected text after ] or }");
  }
}

export function parseYamlDetailed(text) {
  const p = new Parser(text);
  const value = p.parseDocument();
  return { value, lines: p.lineOf, types: p.typeOf };
}

export function parseYaml(text) {
  return parseYamlDetailed(text).value;
}

// Line of a dotted path, or of its nearest parent that has one ("benchmark.models[1].base_url").
export function lineForPath(lines, path) {
  let p = String(path || "");
  while (p) {
    if (lines.has(p)) return lines.get(p);
    const cut = Math.max(p.lastIndexOf("."), p.lastIndexOf("["));
    if (cut <= 0) break;
    p = p.slice(0, cut);
  }
  return lines.get(p) || null;
}
