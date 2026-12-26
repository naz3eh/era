// Exact blast-radius queries: reverse dependency closure over spec refs.
import type { AppGraph, Node } from '../graph/types.ts';
import { resolveRef, specRefs } from '../graph/refs.ts';

export interface Impact {
  changed: string[];
  affected: string[];      // all transitive reverse deps, sorted
  screens: string[];       // affected screen gids
  accepts: string[];       // affected accept gids
}

export function impact(app: AppGraph, changedRefs: string[]): Impact {
  const seeds = new Set<string>();
  for (const ref of changedRefs) {
    // ref may be gid "d.n", kind.name, or bare name
    const n = app.nodes.get(ref)
      ?? [...app.nodes.values()].find(x => `${x.domain}.${x.name}` === ref || x.name === ref || `${x.kind}.${x.name}` === ref);
    if (n) seeds.add(n.gid);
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
