// Graph store: sharded one-file-per-node persistence, append-only revision
// log, and semantic mutations used by `era apply` / `era fix --apply`.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { KINDS, type AppGraph, type DomainManifest, type Kind, type Node, type Spec, gidOf } from './types.ts';
import { writeEdgeIndex } from './edges.ts';

export const NODE_FILE = (domain: string, kind: Kind, name: string) =>
  join('domains', domain, kind, `${name}.json`);
export const DOMAIN_FILE = (domain: string) => join('domains', domain, 'domain.json');
const STATE_FILE = join('.era', 'state.json');
const REV_FILE = join('.era', 'revisions.jsonl');

export interface RevisionEntry { rev: number; gid: string; op: 'add' | 'update' | 'delete'; }

export class GraphError extends Error {
  code: string; gid?: string; counterexample?: unknown; repair?: string;
  constructor(code: string, message: string, extra: Partial<GraphError> = {}) {
    super(message);
    this.code = code; Object.assign(this, extra);
  }
}

// Names are unique per domain across kinds so "<domain>.<name>" refs stay
// unambiguous. The packet names both kinds and gives the one-turn repair.
function dupNameError(domain: string, name: string, existing: string, incoming: string, gid: string): GraphError {
  const pair = [existing, incoming].sort().join('+');
  const repair = pair === 'action+handler'
    ? `rename the handler node to ${name}Impl and update refs to it (action handler= fields point at handler nodes)`
    : `rename the ${incoming} node to a distinct name and update refs to it`;
  return new GraphError('E_DUP_NAME',
    `${gid}: "${name}" collides with the existing ${existing} node in ${domain}; a ${incoming} node cannot reuse it — names are unique per domain across kinds`,
    { gid, repair });
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Reject unenforced comment prose anywhere in the IR (v1 design rule).
const PROSE_KEY = /^(comment|comments|description|note|notes|prose|commentary)$/i;
export function findProseKeys(v: unknown, path = ''): string[] {
  const hits: string[] = [];
  if (Array.isArray(v)) v.forEach((x, i) => hits.push(...findProseKeys(x, `${path}[${i}]`)));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) {
    if (PROSE_KEY.test(k)) hits.push(`${path}.${k}`);
    hits.push(...findProseKeys(x, path ? `${path}.${k}` : k));
  }
  return hits;
}

export function loadApp(root: string): AppGraph {
  const domainsDir = join(root, 'domains');
  const app: AppGraph = { root, domains: new Map(), nodes: new Map(), rev: 0 };
  if (!existsSync(domainsDir)) return app;
  for (const d of readdirSync(domainsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const mpath = join(domainsDir, d.name, 'domain.json');
    if (!existsSync(mpath)) throw new GraphError('E_DOMAIN_MANIFEST', `missing domain.json in domains/${d.name}`);
    const m = JSON.parse(readFileSync(mpath, 'utf8')) as DomainManifest;
    if (m.name !== d.name) throw new GraphError('E_DOMAIN_NAME', `domain.json name "${m.name}" != dir "${d.name}"`);
    m.exports ??= []; m.imports ??= [];
    app.domains.set(d.name, m);
    for (const k of KINDS) {
      const kdir = join(domainsDir, d.name, k);
      if (!existsSync(kdir)) continue;
      for (const f of readdirSync(kdir)) {
        if (!f.endsWith('.json')) continue;
        const name = f.slice(0, -5);
        const raw = JSON.parse(readFileSync(join(kdir, f), 'utf8'));
        if (raw.kind !== undefined && raw.kind !== k)
          throw new GraphError('E_KIND_MISMATCH', `${f}: kind "${raw.kind}" != dir "${k}"`);
        const node: Node = { gid: gidOf(d.name, name), domain: d.name, kind: k, name, rev: raw.rev ?? 1, spec: raw.spec };
        const prior = app.nodes.get(node.gid);
        if (prior)
          throw new GraphError('E_DUP_NAME',
            `${node.gid}: "${name}" exists as both ${prior.kind} and ${k} in ${d.name} (domains/${d.name}/${prior.kind}/${name}.json vs domains/${d.name}/${k}/${name}.json); names are unique per domain across kinds — rename one file`,
            { gid: node.gid, repair: `rename one node file to a distinct name and update refs` });
        app.nodes.set(node.gid, node);
      }
    }
  }
  const sp = join(root, STATE_FILE);
  if (existsSync(sp)) app.rev = JSON.parse(readFileSync(sp, 'utf8')).rev ?? 0;
  // bare-name index: name -> nodes (for unique-global ref fallback)
  const byName = new Map<string, Node[]>();
  for (const n of app.nodes.values()) {
    if (!byName.has(n.name)) byName.set(n.name, []);
    byName.get(n.name)!.push(n);
  }
  app.byName = byName;
  return app;
}

export function readRevisions(root: string): RevisionEntry[] {
  const p = join(root, REV_FILE);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as RevisionEntry);
}

function writeNodeFile(root: string, node: Node) {
  const p = join(root, NODE_FILE(node.domain, node.kind, node.name));
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify({ kind: node.kind, rev: node.rev, spec: node.spec }, null, 2) + '\n');
  renameSync(tmp, p);
}

// Atomic-ish batch mutation: validates all ops first, then writes.
export function mutate(root: string, app: AppGraph, ops: { op: 'add' | 'update' | 'delete'; kind: Kind; domain: string; name: string; spec?: Spec }[]): AppGraph {
  const next: AppGraph = { ...app, domains: new Map(app.domains), nodes: new Map(app.nodes) };
  const rev = app.rev + 1;
  const entries: RevisionEntry[] = [];
  for (const o of ops) {
    const gid = gidOf(o.domain, o.name);
    if (o.op === 'delete') {
      const found = next.nodes.get(gid);
      if (found?.kind !== o.kind) throw new GraphError('E_NODE_MISSING', found ? `no ${o.kind} ${gid}; it is a ${found.kind}` : `no node ${gid}`, { gid });
      next.nodes.delete(gid);
      entries.push({ rev, gid, op: 'delete' });
    } else {
      const gidClash = next.nodes.get(gid);
      if (gidClash && gidClash.kind !== o.kind)
        throw dupNameError(o.domain, o.name, gidClash.kind, o.kind, gid);
      const prose = o.spec ? findProseKeys(o.spec) : [];
      if (prose.length) throw new GraphError('E_COMMENT_PROSE', `${gid}: unenforced comment prose fields rejected: ${prose.join(', ')}`, { gid, repair: 'move intent into accept/policy nodes' });
      const node: Node = { gid, domain: o.domain, kind: o.kind, name: o.name, rev, spec: o.spec as Spec };
      next.nodes.set(gid, node);
      entries.push({ rev, gid, op: o.op });
    }
  }
  // duplicate-name check across kinds inside each touched domain
  const byDom = new Map<string, Map<string, Kind>>();
  for (const n of next.nodes.values()) {
    if (!byDom.has(n.domain)) byDom.set(n.domain, new Map());
    const m = byDom.get(n.domain)!;
    if (m.has(n.name) && m.get(n.name) !== n.kind)
      throw dupNameError(n.domain, n.name, m.get(n.name)!, n.kind, n.gid);
    m.set(n.name, n.kind);
  }
  for (const o of ops) {
    if (o.op === 'delete') {
      const p = join(root, NODE_FILE(o.domain, o.kind, o.name));
      if (existsSync(p)) rmSync(p);
    } else {
      const node = next.nodes.get(gidOf(o.domain, o.name))!;
      writeNodeFile(root, node);
    }
  }
  next.rev = rev;
  const byName = new Map<string, Node[]>();
  for (const n of next.nodes.values()) {
    if (!byName.has(n.name)) byName.set(n.name, []);
    byName.get(n.name)!.push(n);
  }
  next.byName = byName;
  mkdirSync(join(root, '.era'), { recursive: true });
  writeFileSync(join(root, STATE_FILE), JSON.stringify({ rev }) + '\n');
  const rp = join(root, REV_FILE);
  appendFileSync(rp, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  writeEdgeIndex(root, next);
  return next;
}

export function initApp(root: string): AppGraph {
  mkdirSync(join(root, 'domains'), { recursive: true });
  mkdirSync(join(root, '.era'), { recursive: true });
  return loadApp(root);
}

export function readStateRev(root: string): number {
  const sp = join(root, STATE_FILE);
  if (!existsSync(sp)) return 0;
  return JSON.parse(readFileSync(sp, 'utf8')).rev ?? 0;
}

// Load only the named nodes plus every domain manifest. Used by scoped
// verify/impact so wall time tracks subgraph size, not app size.
// gids are "<domain>.<name>"; domain is everything before the first dot.
export function loadSubgraph(root: string, gids: Iterable<string>): AppGraph {
  const app: AppGraph = { root, domains: new Map(), nodes: new Map(), rev: readStateRev(root) };
  const domainsDir = join(root, 'domains');
  if (existsSync(domainsDir)) {
    for (const d of readdirSync(domainsDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const mpath = join(domainsDir, d.name, 'domain.json');
      if (!existsSync(mpath)) continue;
      const m = JSON.parse(readFileSync(mpath, 'utf8')) as DomainManifest;
      m.exports ??= []; m.imports ??= [];
      app.domains.set(d.name, m);
    }
  }
  const wanted = new Set(gids);
  for (const gid of wanted) {
    const dot = gid.indexOf('.');
    if (dot === -1) continue;
    const domain = gid.slice(0, dot), name = gid.slice(dot + 1);
    for (const k of KINDS) {
      const p = join(domainsDir, domain, k, `${name}.json`);
      if (!existsSync(p)) continue;
      const raw = JSON.parse(readFileSync(p, 'utf8'));
      app.nodes.set(gid, { gid, domain, kind: k, name, rev: raw.rev ?? 1, spec: raw.spec });
      break;
    }
  }
  const byName = new Map<string, Node[]>();
  for (const n of app.nodes.values()) {
    if (!byName.has(n.name)) byName.set(n.name, []);
    byName.get(n.name)!.push(n);
  }
  app.byName = byName;
  return app;
}
