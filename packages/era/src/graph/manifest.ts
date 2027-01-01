// Tiered O(1) manifest views: L0 root map, L1 domain manifest, L2 dependency
// context pack with hard --budget N enforcement and --since <rev> deltas.
import { countTokens } from '../tokens.ts';
import { readRevisions } from './store.ts';
import { resolveRef, specRefs } from './refs.ts';
import { gidOf, type AppGraph, type Node, type Kind } from './types.ts';

export interface View { text: string; tokens: number; cursor?: string; }

const KIND_ORDER: Kind[] = ['entity', 'policy', 'action', 'screen', 'accept', 'handler', 'loop'];

function oneLine(spec: Record<string, unknown>, kind: string): string {
  switch (kind) {
    case 'entity': return `${((spec.fields as unknown[]) ?? []).length} fields`;
    case 'policy': return `who=${spec.who} ops=${((spec.ops as string[]) ?? []).join('/')}`;
    case 'action': return spec.op ? `crud:${spec.op}` : spec.handler ? 'handler' : spec.compute ? 'compute' : 'action';
    case 'screen': return `route=${spec.route} blocks=${((spec.blocks as unknown[]) ?? []).length}`;
    case 'accept': return `${((spec.steps as unknown[]) ?? []).length} steps`;
    case 'handler': return `file=${spec.file}`;
    case 'loop': return `trigger=${spec.trigger ?? 'manual'}`;
    default: return '';
  }
}

function nodeLine(n: Node, detail = false): string {
  const base = `- ${n.gid} [${n.kind}] ${oneLine(n.spec as Record<string, unknown>, n.kind)}`;
  return detail ? `${base} rev:${n.rev}` : base;
}

// L0: stays ~200-400 tokens regardless of app size.
export function l0(app: AppGraph): View {
  const lines: string[] = [`rev:${app.rev}`, 'domains:'];
  for (const [name, m] of [...app.domains.entries()].sort()) {
    const nodes = [...app.nodes.values()].filter(n => n.domain === name);
    const counts = KIND_ORDER.map(k => {
      const c = nodes.filter(n => n.kind === k).length;
      return c ? `${k[0]}${c}` : '';
    }).filter(Boolean).join(' ');
    lines.push(`  ${name} (${m.purpose ?? 'no purpose'}) exports:[${m.exports.join(',') || '-'}] imports:[${m.imports.join(',') || '-'}] nodes:${nodes.length} {${counts}}`);
  }
  const text = lines.join('\n');
  return { text, tokens: countTokens(text) };
}

// L1: one domain's full node listing.
export function l1(app: AppGraph, domain: string): View {
  const m = app.domains.get(domain);
  if (!m) return { text: `error: unknown domain "${domain}"`, tokens: 0 };
  const lines = [`domain ${domain} rev:${app.rev}`, `purpose: ${m.purpose ?? '-'}`, `imports: [${m.imports.join(', ') || '-'}]`, 'nodes:'];
  const nodes = [...app.nodes.values()].filter(n => n.domain === domain).sort((a, b) => a.gid.localeCompare(b.gid));
  for (const n of nodes) lines.push(nodeLine(n));
  const text = lines.join('\n');
  return { text, tokens: countTokens(text) };
}

function resolveTarget(app: AppGraph, ref: string): Node | null {
  if (app.nodes.has(ref)) return app.nodes.get(ref)!;
  const hits = [...app.nodes.values()].filter(n => n.name === ref || n.gid === ref);
  return hits.length === 1 ? hits[0] : null;
}

// L2: exact 1-hop dependency closure for a target node.
// Priority: target > forward deps > reverse deps > accepts.
// Budget enforcement drops lowest-priority sections first, then detail,
// then whole nodes with a continuation cursor.
export function l2(app: AppGraph, targetRef: string, budget: number, since?: number): View {
  if (since !== undefined) return sinceDelta(app, since);
  const target = resolveTarget(app, targetRef);
  if (!target) return { text: `error: unknown target "${targetRef}"`, tokens: 0 };

  const fwd = new Map<string, Node>();
  const revDeps = new Map<string, Node>();
  const accepts: Node[] = [];
  const screenByRoute = new Map<string, Node>();
  for (const n of app.nodes.values()) {
    if (n.kind === 'screen') {
      const r = (n.spec as { route?: string }).route;
      if (r) screenByRoute.set(r, n);
    }
  }
  const touchesTarget = (n: Node): boolean => {
    for (const ref of specRefs(n.kind, n.spec as Record<string, unknown>)) {
      try { if (resolveRef(app, n.domain, ref)?.gid === target.gid) return true; } catch { /* checker reports */ }
    }
    // screen blocks reference actions; an accept's `view` step resolves via route -> screen -> its action refs
    if (n.kind === 'accept') {
      for (const s of ((n.spec as { steps?: { view?: string }[] }).steps ?? [])) {
        const scr = s.view ? screenByRoute.get(s.view) : null;
        if (scr && touchesTarget(scr)) return true;
      }
    }
    return false;
  };

  for (const ref of specRefs(target.kind, target.spec as Record<string, unknown>)) {
    try {
      const r = resolveRef(app, target.domain, ref);
      if (r && r.gid !== target.gid) fwd.set(r.gid, r);
    } catch { /* checker reports unresolvable refs */ }
  }
  for (const n of app.nodes.values()) {
    if (n.gid === target.gid) continue;
    if (touchesTarget(n)) {
      if (n.kind === 'accept') accepts.push(n); else revDeps.set(n.gid, n);
    }
  }
  accepts.sort((a, b) => a.gid.localeCompare(b.gid));
  const fwdList = [...fwd.values()].sort((a, b) => a.gid.localeCompare(b.gid));
  const revList = [...revDeps.values()].sort((a, b) => a.gid.localeCompare(b.gid));

  const render = (opts: { specs: boolean; accepts: boolean; reverse: boolean; maxNodes?: number }) => {
    const lines = [`context ${target.gid} rev:${app.rev} budget:${budget}`];
    const groups: [string, Node[]][] = [
      ['target', [target]],
      ['forward', fwdList],
      ['reverse', opts.reverse ? revList : []],
      ['accepts', opts.accepts ? accepts : []],
    ];
    let emitted = 0;
    for (const [label, nodes] of groups) {
      const kept: Node[] = [];
      for (const n of nodes) {
        if (opts.maxNodes !== undefined && emitted >= opts.maxNodes) break;
        kept.push(n); emitted++;
      }
      if (!kept.length) continue;
      lines.push(`${label}:`);
      for (const n of kept) lines.push(nodeLine(n, opts.specs));
    }
    return lines.join('\n');
  };

  const attempts: Parameters<typeof render>[0][] = [
    { specs: true, accepts: true, reverse: true },
    { specs: true, accepts: true, reverse: false },
    { specs: false, accepts: true, reverse: false },
    { specs: false, accepts: false, reverse: false },
  ];
  let text = '', tokens = Infinity, used: typeof attempts[number] | null = null;
  for (const a of attempts) {
    const t = render(a);
    const tok = countTokens(t);
    if (tok <= budget) { text = t; tokens = tok; used = a; break; }
    if (!used) { text = t; tokens = tok; used = a; }
  }
  // node-level trim with cursor if still over
  let cursor: string | undefined;
  if (tokens > budget) {
    const total = 1 + fwdList.length + revList.length + accepts.length;
    for (let keep = total - 1; keep >= 1; keep--) {
      const t = render({ specs: false, accepts: false, reverse: false, maxNodes: keep });
      const tok = countTokens(t);
      if (tok <= budget) { text = t; tokens = tok; used = { specs: false, accepts: false, reverse: false }; break; }
    }
    cursor = `next:l2 ${target.gid} --since rev:${app.rev}`;
  }
  void used;
  return { text, tokens, cursor };
}

// --since <rev>: append-only deltas from the revision log.
export function sinceDelta(app: AppGraph, since: number): View {
  const entries = readRevisions(app.root).filter(e => e.rev > since);
  const gids = [...new Set(entries.map(e => e.gid))];
  const lines = [`delta since:${since} -> rev:${app.rev} changed:${gids.length}`];
  for (const gid of gids) {
    const n = app.nodes.get(gid);
    if (n) lines.push(nodeLine(n, true));
    else lines.push(`- ${gid} [deleted]`);
  }
  const text = lines.join('\n');
  return { text, tokens: countTokens(text) };
}
