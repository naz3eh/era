// Persisted dependency edge index (.era/edges.json). Built on every mutate
// so blast-radius and scoped verify never scan the whole graph: reverse
// closure over `inc` gives dependents, forward closure over `out` gives the
// subgraph an accept needs at runtime (including policy nodes that target
// in-scope entities/actions, which are not spec refs).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AppGraph, Node } from './types.ts';
import { resolveRef, specRefs } from './refs.ts';

export interface EdgeIndex {
  rev: number;
  nodes: Record<string, string>;        // gid -> kind
  out: Record<string, string[]>;        // gid -> gids it depends on
  inc: Record<string, string[]>;        // gid -> gids that depend on it
}

const EDGE_FILE = (root: string) => join(root, '.era', 'edges.json');

// All gids a node depends on: spec refs plus accept view->screen edges.
export function depsOf(app: AppGraph, n: Node, screenByRoute?: Map<string, string>): string[] {
  const deps = new Set<string>();
  for (const ref of specRefs(n.kind, n.spec as Record<string, unknown>)) {
    try {
      const t = resolveRef(app, n.domain, ref);
      if (t && t.gid !== n.gid) deps.add(t.gid);
    } catch { /* checker reports unresolvable refs */ }
  }
  if (n.kind === 'accept') {
    const routes = screenByRoute ?? buildScreenRoutes(app);
    for (const s of ((n.spec as { steps?: { view?: string }[] }).steps ?? [])) {
      const g = s.view ? routes.get(s.view) : undefined;
      if (g && g !== n.gid) deps.add(g);
    }
  }
  return [...deps];
}

export function buildScreenRoutes(app: AppGraph): Map<string, string> {
  const m = new Map<string, string>();
  for (const n of app.nodes.values()) {
    if (n.kind !== 'screen') continue;
    const r = (n.spec as { route?: string }).route;
    if (r) m.set(r, n.gid);
  }
  return m;
}

export function buildEdgeIndex(app: AppGraph): EdgeIndex {
  const routes = buildScreenRoutes(app);
  const idx: EdgeIndex = { rev: app.rev, nodes: {}, out: {}, inc: {} };
  for (const n of app.nodes.values()) {
    idx.nodes[n.gid] = n.kind;
    idx.out[n.gid] = depsOf(app, n, routes);
    for (const d of idx.out[n.gid]) {
      (idx.inc[d] ??= []).push(n.gid);
    }
  }
  return idx;
}

export function writeEdgeIndex(root: string, app: AppGraph): void {
  mkdirSync(join(root, '.era'), { recursive: true });
  writeFileSync(EDGE_FILE(root), JSON.stringify(buildEdgeIndex(app)) + '\n');
}

export function readEdgeIndex(root: string): EdgeIndex | null {
  const p = EDGE_FILE(root);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')) as EdgeIndex; } catch { return null; }
}

// Transitive closure. dir='inc' walks dependents (blast radius),
// dir='out' walks dependencies (runtime subgraph).
export function closure(idx: EdgeIndex, seeds: Iterable<string>, dir: 'out' | 'inc'): Set<string> {
  const seen = new Set<string>(seeds);
  const queue = [...seeds];
  const adj = dir === 'out' ? idx.out : idx.inc;
  while (queue.length) {
    const cur = queue.pop()!;
    for (const next of adj[cur] ?? []) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return seen;
}
