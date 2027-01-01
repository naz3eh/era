// Applied source files (app.era, per-domain .era files, JSON Patch files).
// `era apply <file>` records each one in .era/sources.json so that
// `era fix --apply` can write its repairs back to the text the graph was
// built from. Edits are textual: only the tokens a repair touches change.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const SOURCES_FILE = join('.era', 'sources.json');
const DEFAULT_SOURCE = 'app.era';

// hash is the content last applied successfully; null means the last apply
// was rejected, so the graph does not contain this file.
export interface SourceEntry { path: string; format?: 'slice' | 'jsonpatch'; domain?: string; hash: string | null }

export type SourceEdit =
  | { edit: 'manifest'; domain: string; key: 'exports' | 'imports'; name: string }
  | { edit: 'fieldType'; domain: string; entity: string; from: string[]; to: string }
  | { edit: 'dropModes'; domain: string; action: string; drop: ('op' | 'handler')[] }
  | { edit: 'rename'; domain: string; kind: string; from: string; to: string };

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function readEntries(root: string): SourceEntry[] {
  const p = join(root, SOURCES_FILE);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as SourceEntry[] : [];
}

function writeEntries(root: string, entries: SourceEntry[]): void {
  mkdirSync(join(root, '.era'), { recursive: true });
  writeFileSync(join(root, SOURCES_FILE), JSON.stringify(entries, null, 2) + '\n');
}

export const sourcePath = (root: string, path: string) => resolve(root, path);

export function recordSource(root: string, file: string, text: string, ok: boolean, opts: { format?: 'slice' | 'jsonpatch'; domain?: string } = {}): void {
  const abs = isAbsolute(file) ? file : resolve(file);
  const rel = relative(resolve(root), abs);
  const path = rel.startsWith('..') || isAbsolute(rel) ? abs : rel;
  // last applied goes last, so replaying the list matches the graph
  const rest = readEntries(root).filter(e => e.path !== path);
  writeEntries(root, [...rest, { path, format: opts.format, domain: opts.domain, hash: ok ? sha(text) : null }]);
}

// Recorded files that still exist, in apply order. app.era is included even
// without a record: it may have been applied through stdin or by an older CLI.
export function listSources(root: string): SourceEntry[] {
  const entries = readEntries(root);
  if (!entries.some(e => e.path === DEFAULT_SOURCE)) entries.unshift({ path: DEFAULT_SOURCE, hash: '' });
  return entries.filter(e => existsSync(sourcePath(root, e.path)));
}

// True when the graph already contains this file's exact current content.
export function isApplied(root: string, path: string): boolean {
  const e = readEntries(root).find(x => x.path === path);
  const p = sourcePath(root, path);
  return !!e?.hash && existsSync(p) && e.hash === sha(readFileSync(p, 'utf8'));
}

// Apply an edit to every source file. Returns the paths that changed.
export function editSources(root: string, edit: SourceEdit): string[] {
  const sources = listSources(root).map(s => {
    const text = readFileSync(sourcePath(root, s.path), 'utf8');
    return { s, text, json: s.format === 'jsonpatch' || (!s.format && text.trimStart().startsWith('[')) };
  });
  const changed = new Map<string, string>();
  let declared = false;
  for (const { s, text, json } of sources) {
    const r = json ? editPatch(text, edit) : editSlice(text, edit, s.domain ?? 'app');
    declared ||= r.declared;
    if (r.text !== text) changed.set(s.path, r.text);
  }
  // No file sets this manifest key, so nothing above could carry the repair:
  // state it in the first file that uses the domain. The list replaces the
  // graph's on apply, so it has to include what the graph already has.
  if (edit.edit === 'manifest' && !declared) {
    const names = [...new Set([...manifestList(root, edit.domain, edit.key), edit.name])];
    for (const { s, text, json } of sources) {
      const next = json ? declareInPatch(text, edit, names) : declareInSlice(text, edit, names, s.domain ?? 'app');
      if (next === null) continue;
      changed.set(s.path, next);
      break;
    }
  }
  const entries = readEntries(root);
  for (const [path, next] of changed) {
    const synced = isApplied(root, path);
    writeFileSync(sourcePath(root, path), next);
    const e = entries.find(x => x.path === path);
    // unapplied user edits stay marked as unapplied
    if (e && synced) e.hash = sha(next);
  }
  if (changed.size && entries.length) writeEntries(root, entries);
  return [...changed.keys()];
}

function manifestList(root: string, domain: string, key: 'exports' | 'imports'): string[] {
  const p = join(root, 'domains', domain, 'domain.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8'))[key] ?? [] : [];
}

type ManifestEdit = Extract<SourceEdit, { edit: 'manifest' }>;

// ---- slice files ----
const HEAD = /^(\s*)(domain|entity|action|screen|policy|accept|ok|handler|loop|delete)\b(\s*)(.*)$/;
const KV = /([A-Za-z_][\w.-]*)=("[^"]*"|'[^']*'|[^\s]+)/g; // same tokens as the slice parser
const kindOf = (head: string) => head === 'ok' ? 'accept' : head;
const unquote = (v: string) => v.replace(/^(["'])(.*)\1$/, '$2');

// Visit each directive line with its kind and current domain. Accept
// continuation lines never start with a directive, so they pass through.
function mapDirectives(text: string, domain: string, fn: (line: string, d: { head: string; kind: string; domain: string; name: string }) => string): string {
  let cur = domain;
  return text.split('\n').map(line => {
    const m = line.match(HEAD);
    if (!m) return line;
    const name = m[4].split(/\s+/)[0];
    if (m[2] === 'domain') { if (name) cur = name; return fn(line, { head: 'domain', kind: 'domain', domain: cur, name }); }
    return fn(line, { head: m[2], kind: kindOf(m[2]), domain: cur, name: name.replace(/:$/, '') });
  }).join('\n');
}

function mapKV(line: string, key: string, fn: (value: string) => string | null): string {
  let out = line;
  for (const m of [...line.matchAll(KV)].reverse()) {
    if (m[1] !== key) continue;
    const value = unquote(m[2]);
    const next = fn(value);
    if (next === value) continue;
    const at = m.index!, end = at + m[0].length;
    out = next === null
      ? out.slice(0, at).replace(/\s+$/, '') + out.slice(end)
      : `${out.slice(0, at)}${key}=${/\s/.test(next) ? `"${next}"` : next}${out.slice(end)}`;
  }
  return out;
}

const addCsv = (v: string, name: string) => {
  const items = v.split(',').map(x => x.trim()).filter(Boolean);
  return items.includes(name) ? v : [...items, name].join(',');
};

function editSlice(text: string, e: SourceEdit, domain: string): { text: string; declared: boolean } {
  let declared = false;
  const next = mapDirectives(text, domain, (line, d) => {
    if (e.edit === 'rename') {
      if (d.domain === e.domain && d.kind === e.kind && d.name === e.from)
        return line.replace(/^(\s*\w+\s+)([^\s:]+)/, (_, pre: string) => pre + e.to);
      if (d.kind === 'delete' && d.domain === e.domain) {
        const m = line.match(/^(\s*delete\s+(\S+)\s+)(\S+)(.*)$/);
        return m && m[2] === e.kind && m[3] === e.from ? m[1] + e.to + m[4] : line;
      }
      // only actions point at handler and policy nodes
      if (d.kind === 'action' && (e.kind === 'handler' || e.kind === 'policy'))
        return mapKV(line, e.kind, v => v === `${e.domain}.${e.from}` ? `${e.domain}.${e.to}` : v === e.from && d.domain === e.domain ? e.to : v);
      return line;
    }
    if (d.domain !== e.domain) return line;
    if (e.edit === 'manifest' && d.kind === 'domain')
      return mapKV(line, e.key, v => { declared = true; return addCsv(v, e.name); });
    if (e.edit === 'dropModes' && d.kind === 'action' && d.name === e.action)
      return e.drop.reduce((l, k) => mapKV(l, k, () => null), line);
    if (e.edit === 'fieldType' && d.kind === 'entity' && d.name === e.entity)
      return line.replace(/(\s[\w-]+:)([\w:.-]+)/g, (all, pre: string, type: string) => e.from.includes(type) ? pre + e.to : all);
    return line;
  });
  return { text: next, declared };
}

// Add exports=/imports= to the domain's first line, or open the file with a
// `domain` line when it relies on the implicit starting domain.
function declareInSlice(text: string, e: ManifestEdit, names: string[], start: string): string | null {
  let done = false, implicit = false, seenDomain = false;
  const next = mapDirectives(text, start, (line, d) => {
    if (d.kind === 'domain') {
      seenDomain = true;
      if (done || d.name !== e.domain) return line;
      done = true;
      return line.replace(/^(\s*domain\s+\S+)/, `$1 ${e.key}=${names.join(',')}`);
    }
    if (!seenDomain) implicit = true;
    return line;
  });
  if (done) return next;
  return implicit && start === e.domain ? `domain ${start} ${e.key}=${names.join(',')}\n${text}` : null;
}

// ---- JSON Patch files ----
function editPatch(text: string, e: SourceEdit): { text: string; declared: boolean } {
  let doc: { path?: string; value?: Record<string, unknown> }[];
  try { doc = JSON.parse(text); } catch { return { text, declared: false }; }
  const before = JSON.stringify(doc);
  let declared = false;
  for (const o of doc) {
    const [, domain, kind, name] = String(o.path ?? '').split('/').filter(Boolean);
    const node = o.value;
    const spec = (node && 'spec' in node ? node.spec : node) as Record<string, unknown> | undefined;
    if (e.edit === 'rename') {
      if (domain === e.domain && kind === e.kind && name === e.from) o.path = `/domains/${domain}/${kind}/${e.to}`;
      if (kind === 'action' && spec && (e.kind === 'handler' || e.kind === 'policy')) {
        if (spec[e.kind] === `${e.domain}.${e.from}`) spec[e.kind] = `${e.domain}.${e.to}`;
        else if (spec[e.kind] === e.from && domain === e.domain) spec[e.kind] = e.to;
      }
      continue;
    }
    if (domain !== e.domain || !spec) continue;
    if (e.edit === 'manifest' && kind === 'domain.json' && Array.isArray(spec[e.key])) {
      declared = true;
      spec[e.key] = [...new Set([...spec[e.key] as string[], e.name])];
    } else if (e.edit === 'dropModes' && kind === 'action' && name === e.action) {
      for (const k of e.drop) delete spec[k];
    } else if (e.edit === 'fieldType' && kind === 'entity' && name === e.entity) {
      for (const f of (spec.fields as { type?: string }[] | undefined) ?? []) if (e.from.includes(String(f.type))) f.type = e.to;
    }
  }
  return { text: JSON.stringify(doc) === before ? text : JSON.stringify(doc, null, 2) + '\n', declared };
}

function declareInPatch(text: string, e: ManifestEdit, names: string[]): string | null {
  let doc: { path?: string }[];
  try { doc = JSON.parse(text); } catch { return null; }
  if (!doc.some(o => String(o.path ?? '').startsWith(`/domains/${e.domain}/`))) return null;
  return JSON.stringify([...doc, { op: 'replace', path: `/domains/${e.domain}/domain.json`, value: { [e.key]: names } }], null, 2) + '\n';
}
