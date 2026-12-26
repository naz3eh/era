// Exact blast-radius queries: reverse dependency closure over spec refs.
// Uses the persisted edge index when it is fresh (O(closure)); otherwise
// falls back to scanning the loaded graph.
import type { AppGraph, Node } from '../graph/types.ts';
import { resolveRef, specRefs } from '../graph/refs.ts';
import { readEdgeIndex, closure } from '../graph/edges.ts';
import { readStateRev } from '../graph/store.ts';

export interface Impact {
  changed: string[];
  affected: string[];      // all transitive reverse deps, sorted
  screens: string[];       // affected screen gids
  accepts: string[];       // affected accept gids
}

export function impact(app: AppGraph, changedRefs: string[]): Impact {
  // ref forms: gid "d.n", kind.name "action.list", or unique bare name
  const resolveSeed = (ref: string): Node | null => {
    const direct = app.nodes.get(ref);
    if (direct) return direct;
    if (ref.includes('.')) return [...app.nodes.values()].find(x => `${x.kind}.${x.name}` === ref) ?? null;
    const hits = app.byName?.get(ref) ?? [...app.nodes.values()].filter(x => x.name === ref);
    return hits.length === 1 ? hits[0] : null;
  };
  const seeds = new Set<string>();
  for (const ref of changedRefs) {
    const n = resolveSeed(ref);
    if (n) seeds.add(n.gid);
  }
  // fast path: fresh persisted edge index -> closure without scanning nodes
  const idx = readEdgeIndex(app.root);
  if (idx && idx.rev === readStateRev(app.root)) {
    const affectedGids = [...closure(idx, seeds, 'inc')].filter(g => !seeds.has(g));
    const all = affectedGids.map(g => ({ gid: g, kind: idx.nodes[g] }));
    return {
      changed: [...seeds].sort(),
      affected: affectedGids.sort(),
      screens: all.filter(n => n.kind === 'screen').map(n => n.gid).sort(),
      accepts: all.filter(n => n.kind === 'accept').map(n => n.gid).sort(),
    };
  }
  // reverse adjacency
  const dependents = new Map<string, Set<string>>();
  const link = (from: string, to: string) => {
    if (!dependents.has(to)) dependents.set(to, new Set());
    dependents.get(to)!.add(from);
  };
  for (const n of app.nodes.values()) {
    for (const ref of specRefs(n.kind, n.spec as Record<string, unknown>)) {
      try {
        const t = resolveRef(app, n.domain, ref);
        if (t && t.gid !== n.gid) link(n.gid, t.gid);
      } catch { /* unresolvable: checker reports */ }
    }
  }
  // accepts also depend on screens via view routes
  const screenRoutes = new Map<string, string>();
  for (const n of app.nodes.values()) if (n.kind === 'screen') {
    const r = (n.spec as { route?: string }).route;
    if (r) screenRoutes.set(r, n.gid);
  }
  for (const n of app.nodes.values()) {
    if (n.kind !== 'accept') continue;
    for (const s of ((n.spec as { steps?: { view?: string }[] }).steps ?? [])) {
      const g = s.view ? screenRoutes.get(s.view) : undefined;
      if (g) link(n.gid, g);
    }
  }
  // transitive closure
  const affected = new Set<string>();
  const queue = [...seeds];
  while (queue.length) {
    const cur = queue.pop()!;
    for (const dep of dependents.get(cur) ?? []) {
      if (!affected.has(dep) && !seeds.has(dep)) { affected.add(dep); queue.push(dep); }
    }
  }
  const all = [...app.nodes.values()].filter(n => affected.has(n.gid));
  return {
    changed: [...seeds].sort(),
    affected: [...affected].sort(),
    screens: all.filter(n => n.kind === 'screen').map(n => n.gid).sort(),
    accepts: all.filter(n => n.kind === 'accept').map(n => n.gid).sort(),
  };
}
