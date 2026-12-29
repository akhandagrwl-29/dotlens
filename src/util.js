import fs from 'node:fs/promises';
import path from 'node:path';

/** Read and parse a JSON file. Never throws: returns {data} or {error}. */
export async function readJson(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    return { error: e.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' ? { data } : { error: 'invalid' };
  } catch {
    return { error: 'invalid' };
  }
}

/** Read at most `max` bytes of a text file. Returns null if it can't be read. */
export async function readText(file, max = 512 * 1024) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.min(size, max));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { text: buf.subarray(0, bytesRead).toString('utf8'), truncated: size > max, size };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/**
 * Split a Markdown file into its YAML frontmatter and body.
 * Handles the subset that skills, agents and commands use: `key: value`,
 * quoted values, block text (| and >), and simple lists.
 */
export function parseFrontmatter(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const [, key, raw] = kv;
    const rest = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || /^\s*-\s/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
      rest.push(lines[++i]);
    }
    let value = raw.trim();
    if (/^[|>][+-]?\d?$/.test(value)) {
      const parts = rest.map((l) => l.trim());
      value = value[0] === '|' ? parts.join('\n').trim() : parts.join(' ').replace(/\s+/g, ' ').trim();
    } else if (value === '' && rest.some((l) => /^\s*-\s/.test(l))) {
      value = rest.filter((l) => /^\s*-\s/.test(l)).map((l) => unquote(l.replace(/^\s*-\s+/, '').trim())).join(', ');
    } else {
      value = unquote([value, ...rest.map((l) => l.trim()).filter(Boolean)].join(' ').trim());
    }
    meta[key] = value;
  }
  return { meta, body: src.slice(m[0].length) };
}

function unquote(s) {
  const q = /^"((?:[^"\\]|\\.)*)"$/.exec(s) || /^'((?:[^']|'')*)'$/.exec(s);
  if (!q) return s;
  return s[0] === '"' ? q[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\') : q[1].replace(/''/g, "'");
}

/** Rough size in tokens. Real tokenizers differ; the app always labels this as approximate. */
export const approxTokens = (s) => Math.ceil(String(s ?? '').length / 4);

const SECRET_PATTERNS = [
  /\b(sk|pk|rk)[-_](?:ant|live|test|proj)?[-_]?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const HIDDEN = '•••hidden•••';

/** Hide values that look like credentials. Best effort: a pattern list can't catch everything. */
export function maskSecrets(text) {
  let out = String(text ?? '');
  for (const re of SECRET_PATTERNS) out = out.replace(re, HIDDEN);
  out = out.replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${HIDDEN}`);
  out = out.replace(/(:\/\/[^\s/:@]+:)[^\s/@]+(@)/g, `$1${HIDDEN}$2`);
  out = out.replace(
    /((?:api[_-]?key|secret|token|passw(?:or)?d|credential|auth)[\w-]*["']?\s*[:=]\s*["']?)(?!•)([^\s"',;}{$<(]{6,})/gi,
    `$1${HIDDEN}`,
  );
  return out;
}

const SECRET_KEY = /key|token|secret|passw|credential|auth|cookie|session/i;

/** Copy of a JSON value with every env and header value, and every secret-looking key, hidden. */
export function redactJson(value, key = '', inEnv = false) {
  if (Array.isArray(value)) return value.map((v) => redactJson(v, key, inEnv));
  if (value && typeof value === 'object') {
    const env = inEnv || key === 'env' || key === 'headers';
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactJson(v, k, env)]));
  }
  if (typeof value === 'string') {
    if (inEnv || (SECRET_KEY.test(key) && value.length >= 6)) return HIDDEN;
    return maskSecrets(value);
  }
  return inEnv ? HIDDEN : value;
}

/** Is `child` the same as, or inside, `parent`? Both must be absolute. */
export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

export const toPosix = (p) => p.split(path.sep).join('/');

/** Local calendar day, as YYYY-MM-DD. */
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Run `fn` over `items`, at most `limit` at a time. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
