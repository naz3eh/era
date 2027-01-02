// Semantic edit operations: compact slice-op syntax and readable JSON Patch,
// both compiling to the same graph mutations. Slice grammar (one correct
// form per construct, no comment prose):
//
//   domain <name> [exports=a,b] [imports=c,d] [purpose="..."]   switch current domain
//   entity <name> <field>:<type>[!][=default] ... [ | <who> ]
//   action <name> [op=<crud>] [entity=<eid>] [route=<r>] [method=GET|POST]
//                [handler=<hid>] [compute=<json>] [policy=<who>]
//   screen <name> @<route> [+ text "..."] [+ list <aid> [fields a,b]]
//                [+ form <name> action=<aid> [fields f:t!,...]] [+ detail <aid>]
//   policy <name> on <target> who=<who> ops=<csv> [fields=<csv>]
//   accept <name>: <step> ; <step> ...   (steps below; may span lines —
//                                        any non-directive line continues it)
//   handler <name> file=<path> [entry=<fn>] [inputs=<json>] [effects=<csv>]
//   loop <name> [domain=<d>] [tokens=<n>] [turns=<n>]
//   delete <kind> <name>
//
// Accept steps:
//   call <aid> [k=v ...] [as <name>]
//   => <aid> has [k=v ...]            (invoke aid, assert a row matches)
//   => view <route> contains "<text>"
//   => view <route> form <name> fields a,b
//   => view <route> link <href>
//   => status <code>                  (asserts the last response's status)
//   view <route> contains "<text>"    (standalone, no call needed)
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS, type AcceptStep, type Kind, type Spec } from './graph/types.ts';
import { GraphError, loadApp, mutate, type AppGraph } from './graph/store.ts';
import { checkApp } from './check/checker.ts';
import { recordSource } from './sources.ts';

export interface Op { op: 'add' | 'update' | 'delete'; kind: Kind; domain: string; name: string; spec?: Spec }
export interface ApplyResult { app: AppGraph; ops: number; errors: { code: string; message: string }[] }

const KV = /([A-Za-z_][\w.-]*)=("([^"]*)"|'([^']*)'|[^\s]+)/g;
function parseKV(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(KV)) out[m[1]] = m[3] ?? m[4] ?? m[2];
  return out;
}
function csv(s: string | undefined): string[] | undefined {
  return s === undefined ? undefined : s.split(',').map(x => x.trim()).filter(Boolean);
}

// ---- value coercion for accept `with`/`has` k=v ----
function coerce(v: string): unknown {
  if ((v.startsWith('"') && v.endsWith('"') && v.length > 1) || (v.startsWith("'") && v.endsWith("'") && v.length > 1))
    return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v !== '' && !isNaN(Number(v))) return Number(v);
  return v;
}

function parseFields(spec: string): { name: string; type: string; required?: boolean; default?: unknown }[] {
  // fields are comma-separated name:type[!][=default]
  return spec.split(',').map(part => {
    const p = part.trim();
    const m = p.match(/^([\w-]+):([\w:.-]+)([!*]?)(?:=(.*))?$/);
    if (!m) throw new GraphError('E_SLICE_FIELD', `bad field spec "${p}"`);
    const f: { name: string; type: string; required?: boolean; default?: unknown } = { name: m[1], type: m[2] };
    if (m[3] === '!') f.required = true;
    if (m[4] !== undefined) f.default = coerce(m[4]);
    return f;
  });
}

function parseEntityRest(rest: string[]): { fields: unknown[]; who?: string } {
  const fields: unknown[] = [];
  let who: string | undefined;
  for (const tok of rest) {
    if (tok === '|') { who = rest[rest.indexOf(tok) + 1]; break; }
    const m = tok.match(/^([\w-]+):([\w:.-]+)([!*]?)(?:=(.*))?$/);
    if (!m) throw new GraphError('E_SLICE_FIELD', `bad entity field "${tok}"`);
    const f: Record<string, unknown> = { name: m[1], type: m[2] };
    if (m[3] === '!') f.required = true;
    if (m[4] !== undefined) f.default = coerce(m[4]);
    fields.push(f);
  }
  return { fields, who };
}

function parseAcceptSteps(body: string): AcceptStep[] {
  const steps: AcceptStep[] = [];
  // split on '=>' boundaries and ';'
  const segs = body.split(/=>|;/).map(s => s.trim()).filter(Boolean);
  for (const seg of segs) {
    if (seg.startsWith('user ')) {
      steps.push({ do: 'user', user: coerce(seg.slice(5).trim()) as string | number });
      continue;
    }
    if (seg.startsWith('call ')) {
      const m = seg.match(/^call\s+(\S+)(.*)$/);
      let tail = m![2];
      // `as <name>` binds the result; also accept as=<name>
      let as: string | undefined;
      const asM = tail.match(/\bas\s+([A-Za-z_]\w*)\s*$/);
      if (asM) { as = asM[1]; tail = tail.slice(0, asM.index); }
      const kv = parseKV(tail);
      if (kv.as) as = kv.as;
      const withRest = { ...kv }; delete withRest.as;
      const args = Object.keys(withRest).length ? Object.fromEntries(Object.entries(withRest).map(([k, v]) => [k, coerce(v)])) : undefined;
      steps.push({ do: 'call', action: m![1], with: args, as });
      continue;
    }
    if (seg.startsWith('view ')) {
      // view <route> contains "x" | form <name> fields a,b | link <href>
      const m = seg.match(/^view\s+(\S+)(.*)$/);
      const route = m![1]; const rest = m![2];
      const step: AcceptStep = { do: 'expect', view: route };
      const cm = rest.match(/contains\s+"([^"]*)"/);
      if (cm) (step as { contains?: string }).contains = cm[1];
      const fm = rest.match(/form\s+(\S+)\s+fields\s+([\w,-]+)/);
      if (fm) { (step as { form?: string }).form = fm[1]; (step as { fields?: string[] }).fields = fm[2].split(','); }
      const lm = rest.match(/link\s+(\S+)/);
      if (lm) (step as { link?: string }).link = lm[1];
      steps.push(step);
      continue;
    }
    // expectation segments: <aid> has k=v | status <code> | view ...
    // <aid> with k=v ... has k=v | count n | empty   (input args + assertion)
    const wm = seg.match(/^(\S+)\s+with\s+(.+)$/);
    if (wm) {
      const rest = wm[2];
      const th = rest.match(/^(.*?)\s+has\s+(.*)$/);
      const tc = rest.match(/^(.*?)\s+count\s+(\d+)$/);
      const te = rest.match(/^(.*?)\s+empty\s*$/);
      const chosen = th ?? tc ?? te;
      if (!chosen) throw new GraphError('E_SLICE_STEP', `bad expect-with step "${seg}"`);
      const input = parseKV(chosen[1]);
      const inputObj = Object.keys(input).length ? Object.fromEntries(Object.entries(input).map(([k, v]) => [k, coerce(v)])) : undefined;
      if (th) {
        const kv = parseKV(th[2]);
        steps.push({ do: 'expect', action: wm[1], input: inputObj, where: Object.fromEntries(Object.entries(kv).map(([k, v]) => [k, coerce(v)])) });
      } else if (tc) steps.push({ do: 'expect', action: wm[1], input: inputObj, count: Number(tc[2]) });
      else steps.push({ do: 'expect', action: wm[1], input: inputObj, count: 0 });
      continue;
    }
    const cm = seg.match(/^(\S+)\s+count\s+(\d+)$/);
    if (cm) { steps.push({ do: 'expect', action: cm[1], count: Number(cm[2]) }); continue; }
    const em = seg.match(/^(\S+)\s+empty$/);
    if (em) { steps.push({ do: 'expect', action: em[1], count: 0 }); continue; }
    const hm = seg.match(/^(\S+)\s+has\s+(.*)$/);
    if (hm) {
      const kv = parseKV(hm[2]);
      steps.push({ do: 'expect', action: hm[1], where: Object.fromEntries(Object.entries(kv).map(([k, v]) => [k, coerce(v)])) });
      continue;
    }
    const sm = seg.match(/^status\s+(\d+)/);
    if (sm) { steps.push({ do: 'expect', status: Number(sm[1]) }); continue; }
    if (seg.startsWith('view ')) { /* handled above */ }
    throw new GraphError('E_SLICE_STEP', `bad accept step "${seg}"`);
  }
  return steps;
}

// Parse compact slice ops into mutation ops. `currentDomain` starts at
// opts.domain ?? 'app'; `domain <name>` lines switch it.
// Accept blocks may span multiple lines: any line that does not start with
// a directive keyword continues the open accept's step list.
const SLICE_DIRECTIVE = /^(domain|entity|action|screen|policy|accept|ok|handler|loop|delete)\b/;

export function parseSlice(src: string, opts: { domain?: string } = {}): Op[] {
  const ops: Op[] = [];
  let domain = opts.domain ?? 'app';
  const logical: string[] = [];
  let acceptOpen = false;
  for (const raw of src.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (SLICE_DIRECTIVE.test(line)) {
      logical.push(line);
      acceptOpen = /^(accept|ok)\b/.test(line);
    } else if (acceptOpen && logical.length) {
      logical[logical.length - 1] += ' ' + line;
    } else {
      logical.push(line);
    }
  }
  for (const line of logical) {
    const sp = line.indexOf(' ');
    const head = sp === -1 ? line : line.slice(0, sp);
    const rest = sp === -1 ? '' : line.slice(sp + 1).trim();
    const toks = rest.split(/\s+/).filter(Boolean);

    if (head === 'domain') {
      const name = toks[0];
      if (!name) throw new GraphError('E_SLICE_DOMAIN', 'domain needs a name');
      domain = name;
      const kv = parseKV(rest.slice(name.length));
      const manifest: Record<string, unknown> = {};
      if (kv.exports !== undefined) manifest.exports = csv(kv.exports);
      if (kv.imports !== undefined) manifest.imports = csv(kv.imports);
      if (kv.purpose !== undefined) manifest.purpose = kv.purpose;
      if (Object.keys(manifest).length)
        ops.push({ op: 'update', kind: 'loop', domain: name, name: '__manifest__', spec: manifest as Spec });
      continue;
    }
    if (head === 'entity') {
      const name = toks[0];
      const { fields, who } = parseEntityRest(toks.slice(1));
      ops.push({ op: 'add', kind: 'entity', domain, name, spec: { fields } as Spec });
      if (who) ops.push({ op: 'add', kind: 'policy', domain, name: `${name}_policy`, spec: { target: name, who, ops: ['read', 'create', 'update', 'delete', 'list'] } as Spec });
      continue;
    }
    if (head === 'action') {
      const name = toks[0];
      const kv = parseKV(rest.slice(name.length));
      const spec: Record<string, unknown> = {};
      if (kv.op) spec.op = kv.op;
      if (kv.entity) spec.entity = kv.entity;
      if (kv.route) spec.route = kv.route;
      if (kv.method) spec.method = kv.method;
      if (kv.handler) spec.handler = kv.handler;
      if (kv.compute) spec.compute = JSON.parse(kv.compute);
      if (kv.policy) spec.policy = kv.policy === 'any' || kv.policy === 'auth' || kv.policy === 'owner' || kv.policy.startsWith('role:') ? kv.policy : kv.policy;
      ops.push({ op: 'add', kind: 'action', domain, name, spec: spec as Spec });
      continue;
    }
    if (head === 'screen') {
      const name = toks[0];
      const at = rest.indexOf('@');
      if (at === -1) throw new GraphError('E_SLICE_SCREEN', `screen needs @route: "${line}"`);
      const route = rest.slice(at + 1).split(/\s+/)[0];
      const blocks: Record<string, unknown>[] = [];
      // split on ' + ' separators for blocks
      const blockStr = rest.slice(at + 1 + route.length);
      for (const seg of blockStr.split(/\s\+\s|\s*\+\s*/).map(s => s.trim()).filter(Boolean)) {
        if (seg.startsWith('text ')) { blocks.push({ type: 'text', content: seg.slice(5).replace(/^"|"$/g, '') }); continue; }
        if (seg.startsWith('list ')) {
          const m = seg.match(/^list\s+(\S+)(?:\s+fields=([\w,-]+))?/);
          blocks.push({ type: 'list', action: m![1], fields: m![2]?.split(',') });
          continue;
        }
        if (seg.startsWith('form ')) {
          const m = seg.match(/^form\s+(\S+)(.*)$/);
          const fname = m![1];
          const kv = parseKV(m![2]);
          const flds = kv.fields ? parseFields(kv.fields) : [];
          blocks.push({ type: 'form', name: fname, action: kv.action, fields: flds, submit: kv.submit });
          continue;
        }
        if (seg.startsWith('detail ')) { blocks.push({ type: 'detail', action: seg.slice(7).trim() }); continue; }
        throw new GraphError('E_SLICE_SCREEN', `bad screen block "${seg}"`);
      }
      ops.push({ op: 'add', kind: 'screen', domain, name, spec: { route, blocks } as Spec });
      continue;
    }
    if (head === 'policy') {
      // policy <name> on <target> who=<who> ops=<csv> [fields=<csv>]
      const m = rest.match(/^(\S+)\s+on\s+(\S+)\s*(.*)$/);
      if (!m) throw new GraphError('E_SLICE_POLICY', `policy needs "on <target>": "${line}"`);
      const [, name, on, kvSrc] = m;
      const kv = parseKV(kvSrc);
      if (!kv.who || !kv.ops) throw new GraphError('E_SLICE_POLICY', `policy needs who=/ops=: "${line}"`);
      ops.push({ op: 'add', kind: 'policy', domain, name, spec: { target: on, who: kv.who, ops: kv.ops.split(','), fields: csv(kv.fields) } as Spec });
      continue;
    }
    if (head === 'accept' || head === 'ok') {
      const name = toks[0]?.replace(/:$/, '') ?? '';
      const body = rest.slice(name.length).replace(/^:\s*/, '');
      ops.push({ op: 'add', kind: 'accept', domain, name, spec: { steps: parseAcceptSteps(body) } as Spec });
      continue;
    }
    if (head === 'handler') {
      const name = toks[0];
      const kv = parseKV(rest.slice(name.length));
      if (!kv.file) throw new GraphError('E_SLICE_HANDLER', `handler needs file=: "${line}"`);
      ops.push({ op: 'add', kind: 'handler', domain, name, spec: { file: kv.file, entry: kv.entry, inputs: kv.inputs ? JSON.parse(kv.inputs) : undefined, outputs: kv.outputs ? JSON.parse(kv.outputs) : undefined, effects: csv(kv.effects) } as Spec });
      continue;
    }
    if (head === 'loop') {
      const name = toks[0];
      const kv = parseKV(rest.slice(name.length));
      ops.push({ op: 'add', kind: 'loop', domain, name, spec: { trigger: 'manual', domain: kv.domain, budget: { tokens: kv.tokens ? Number(kv.tokens) : undefined, turns: kv.turns ? Number(kv.turns) : undefined } } as Spec });
      continue;
    }
    if (head === 'delete') {
      const kind = toks[0] as Kind;
      const name = toks[1];
      if (!KINDS.includes(kind)) throw new GraphError('E_SLICE_DELETE', `bad kind "${kind}"`);
      ops.push({ op: 'delete', kind, domain, name });
      continue;
    }
    throw new GraphError('E_SLICE_LINE', `unrecognized slice op "${line}"`);
  }
  return ops;
}

// ---- JSON Patch subset (RFC 6902-ish) over /domains/<d>/<kind>/<name> ----
export function parsePatch(src: string): { path: string; op: 'add' | 'replace' | 'remove'; value?: unknown }[] {
  const doc = JSON.parse(src);
  if (!Array.isArray(doc)) throw new GraphError('E_PATCH_FORMAT', 'JSON Patch must be an array of ops');
  return doc.map((o: Record<string, unknown>) => {
    const op = String(o.op) as 'add' | 'replace' | 'remove';
    if (!['add', 'replace', 'remove'].includes(op)) throw new GraphError('E_PATCH_OP', `bad op "${o.op}"`);
    const path = String(o.path ?? '');
    if (!path.startsWith('/domains/')) throw new GraphError('E_PATCH_PATH', `path must start /domains/: "${path}"`);
    if (op !== 'remove' && (!o.value || typeof o.value !== 'object')) throw new GraphError('E_PATCH_FORMAT', `${op} ${path} needs an object in "value"`);
    if (op === 'remove' && path.endsWith('/domain.json')) throw new GraphError('E_PATCH_OP', `a domain cannot be removed: "${path}"`);
    return { path, op, value: o.value };
  });
}

function patchToOps(patch: ReturnType<typeof parsePatch>, app: AppGraph): Op[] {
  const ops: Op[] = [];
  for (const p of patch) {
    const seg = p.path.split('/').filter(Boolean); // domains/<d>/<kind>/<name> or domains/<d>/domain.json
    if (seg.length === 3 && seg[2] === 'domain.json') {
      // manifest patch -> handled as meta op; store as pseudo update on domain
      ops.push({ op: p.op === 'remove' ? 'delete' : 'update', kind: 'loop', domain: seg[1], name: '__manifest__', spec: p.value as Spec });
      continue;
    }
    if (seg.length !== 4) throw new GraphError('E_PATCH_PATH', `expected /domains/<d>/<kind>/<name>, got "${p.path}"`);
    const [, domain, kind, name] = seg;
    if (!KINDS.includes(kind as Kind)) throw new GraphError('E_PATCH_KIND', `bad kind "${kind}"`);
    // value may be the bare spec or a full node file {kind, rev, spec}
    const raw = p.value as Record<string, unknown> | undefined;
    const spec = (raw && typeof raw === 'object' && 'spec' in raw ? raw.spec : raw) as Spec | undefined;
    if (p.op === 'remove') ops.push({ op: 'delete', kind: kind as Kind, domain, name });
    else ops.push({ op: p.op === 'add' && app.nodes.has(`${domain}.${name}`) ? 'update' : p.op === 'replace' ? 'update' : 'add', kind: kind as Kind, domain, name, spec });
  }
  return ops;
}

// ---- apply ----
export function applyOps(root: string, ops: Op[], opts: { check?: boolean } = {}): ApplyResult {
  let app = loadApp(root);
  if (!ops.length) return { app, ops: 0, errors: [] };
  // ensure referenced domains exist (auto-create manifest)
  for (const o of ops) {
    if (!app.domains.has(o.domain)) {
      const mpath = join(root, 'domains', o.domain);
      mkdirSync(mpath, { recursive: true });
      writeFileSync(join(mpath, 'domain.json'), JSON.stringify({ name: o.domain, purpose: '', exports: [], imports: [] }, null, 2) + '\n');
      app = loadApp(root);
    }
  }
  const realOps = ops.filter(o => o.name !== '__manifest__');
  const manifestOps = ops.filter(o => o.name === '__manifest__');
  // apply manifest patches first (they affect boundary checks)
  for (const mo of manifestOps) {
    const mpath = join(root, 'domains', mo.domain, 'domain.json');
    const cur = existsSync(mpath) ? JSON.parse(readFileSync(mpath, 'utf8')) : { name: mo.domain, exports: [], imports: [] };
    const merged = mo.spec && typeof mo.spec === 'object' ? { ...cur, ...(mo.spec as object) } : cur;
    writeFileSync(mpath, JSON.stringify(merged, null, 2) + '\n');
    app = loadApp(root);
  }
  app = mutate(root, app, realOps);
  const errors: { code: string; message: string }[] = [];
  if (opts.check !== false) {
    const res = checkApp(app, root);
    for (const e of res.errors) errors.push({ code: e.code, message: e.message });
  }
  return { app, ops: ops.length, errors };
}

export function parseSource(src: string, app: AppGraph, opts: { format?: 'slice' | 'jsonpatch'; domain?: string } = {}): Op[] {
  const format = opts.format ?? (src.trimStart().startsWith('[') ? 'jsonpatch' : 'slice');
  return format === 'jsonpatch' ? patchToOps(parsePatch(src), app) : parseSlice(src, { domain: opts.domain });
}

// `file` names where src came from, so fix --apply can write repairs back.
export function applySource(root: string, src: string, opts: { format?: 'slice' | 'jsonpatch'; domain?: string; check?: boolean; file?: string } = {}): ApplyResult {
  let ok = false;
  try {
    const r = applyOps(root, parseSource(src, loadApp(root), opts), opts);
    ok = true;
    return r;
  } finally {
    if (opts.file) recordSource(root, opts.file, src, ok, opts);
  }
}
