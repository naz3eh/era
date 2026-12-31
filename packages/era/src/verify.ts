// Headless proof receipts: deterministic simulator over accept nodes.
// Seeded in-memory node:sqlite, frozen clock, no browser. Each accept node
// produces a tiny structured receipt: pass/fail per step with evidence.
import { openEngine, callAction, renderScreen, resolveUser, substitute, type Engine, type CallCtx } from './runtime/engine.ts';
import { loadApp, loadSubgraph, readRevisions, readStateRev, type AppGraph } from './graph/store.ts';
import { readEdgeIndex, closure } from './graph/edges.ts';
import { impact } from './check/impact.ts';
import type { AcceptSpec, AcceptStep, Node, ScreenSpec } from './graph/types.ts';

export const VERIFY_NOW = new Date('2026-01-01T00:00:00.000Z');

export interface StepReceipt { step: number; do: string; pass: boolean; detail: string }
export interface AcceptReceipt {
  accept: string; pass: boolean; ms: number;
  steps: StepReceipt[];
}
export interface VerifyResult {
  rev: number; scoped: boolean; since?: number; accepts: number;
  passed: number; failed: number; receipts: AcceptReceipt[];
  verifyMs: number; lazy?: boolean;
}

function subst(v: unknown, vars: Record<string, unknown>): unknown {
  const got = substitute(v, vars);
  if (typeof got === 'object' && got !== null && 'id' in (got as object)) return (got as { id: unknown }).id;
  return got;
}
function substObj(o: Record<string, unknown> | undefined, vars: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!o) return o;
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, subst(v, vars)]));
}

function rowsOf(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  const b = body as { rows?: Record<string, unknown>[] };
  return b?.rows ?? (body && typeof body === 'object' ? [body as Record<string, unknown>] : []);
}

function matchWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    const rv = row[k];
    if (v === true) return rv === 1 || rv === true || rv === '1' || rv === 'true';
    if (v === false) return rv === 0 || rv === false || rv === '0' || rv === 'false';
    if (typeof v === 'number' && typeof rv === 'number' && Math.abs(rv - v) < 1e-6) return true;
    return rv === v || String(rv) === String(v);
  });
}

async function runAccept(engine: Engine, node: Node): Promise<AcceptReceipt> {
  const t0 = performance.now();
  const spec = node.spec as AcceptSpec;
  const steps: StepReceipt[] = [];
  const vars: Record<string, unknown> = {};
  const ctx: CallCtx = {};
  let lastStatus = 0;
  let lastBody: unknown = null;
  const all = spec.steps ?? [];
  const isStatus = (s?: AcceptStep) => s?.do === 'expect' && 'status' in s && s.status !== undefined;

  for (const [i, s] of all.entries()) {
    const base = { step: i, do: s.do };
    try {
      if (s.do === 'user') {
        const v = subst(s.user, vars);
        const u = resolveUser(engine, typeof v === 'object' && v !== null ? (v as { id?: unknown }).id ?? (v as { email?: unknown }).email : v);
        ctx.user = u;
        steps.push({ ...base, pass: !!u, detail: u ? `user=${u.id} role=${u.role}` : `unknown user ${JSON.stringify(v)}` });
        continue;
      }
      if (s.do === 'call') {
        const r = await callAction(engine, s.action, substObj(s.with, vars) ?? {}, ctx, vars);
        lastStatus = r.status; lastBody = r.body;
        if (s.as) vars[s.as] = r.body;
        // a status step right after the call owns the verdict, so an expected
        // rejection (`call x => status 401`) can pass
        steps.push({ ...base, pass: r.status < 400 || isStatus(all[i + 1]), detail: `status=${r.status}` });
        continue;
      }
      // Before the action branch: graphs written by older versions carry the
      // preceding call's action on status steps. A status step asserts on the
      // last response and never invokes the action again.
      if (s.do === 'expect' && isStatus(s)) {
        const want = (s as { status: number }).status;
        const pass = lastStatus === want;
        steps.push({ ...base, pass, detail: `status=${lastStatus} want=${want}` });
        continue;
      }
      if (s.do === 'expect' && 'action' in s && s.action) {
        const st = s as Extract<AcceptStep, { do: 'expect'; action: string }>;
        const r = await callAction(engine, s.action, substObj(st.input, vars) ?? {}, ctx, vars);
        lastStatus = r.status; lastBody = r.body;
        const rows = rowsOf(r.body);
        if (st.count !== undefined) {
          const bodyCount = (r.body as { count?: number })?.count;
          const n = bodyCount ?? rows.length;
          const pass = n === st.count;
          steps.push({ ...base, pass, detail: pass ? `count=${n}` : `count=${n} want=${st.count} body=${JSON.stringify(r.body).slice(0, 120)}` });
          continue;
        }
        const where = substObj(st.where, vars) ?? {};
        const hit = rows.some(row => matchWhere(row, where));
        steps.push({ ...base, pass: hit, detail: hit ? `matched ${JSON.stringify(where)}` : `no row matched ${JSON.stringify(where)} in ${JSON.stringify(r.body).slice(0, 120)}` });
        continue;
      }
      if (s.do === 'expect' && 'view' in s && s.view) {
        const scr = findScreen(engine.app, s.view);
        if (!scr) { steps.push({ ...base, pass: false, detail: `no screen at ${s.view}` }); continue; }
        const { html, a11y } = await renderScreen(engine, scr, ctx, vars);
        const hay = `${html}\n${a11y}`;
        let ok = true; const fails: string[] = [];
        const st = s as Extract<AcceptStep, { do: 'expect'; view: string }>;
        if (st.contains !== undefined && !hay.includes(st.contains)) { ok = false; fails.push(`missing "${st.contains}"`); }
        if (st.link !== undefined && !html.includes(`href="${st.link}"`) && !a11y.includes(st.link)) { ok = false; fails.push(`missing link ${st.link}`); }
        if (st.form !== undefined) {
          if (!html.includes(`data-form="${st.form}"`) && !a11y.includes(`form ${st.form}`)) { ok = false; fails.push(`missing form ${st.form}`); }
          for (const f of st.fields ?? []) {
            if (!html.includes(`name="${f}"`) && !a11y.includes(`field ${f}`)) { ok = false; fails.push(`form ${st.form} missing field ${f}`); }
          }
        }
        steps.push({ ...base, pass: ok, detail: ok ? `view ${s.view} ok` : fails.join('; ') });
        continue;
      }
      steps.push({ ...base, pass: false, detail: 'unrecognized step' });
    } catch (e) {
      steps.push({ ...base, pass: false, detail: `error: ${(e as Error).message}` });
    }
  }
  const pass = steps.every(s => s.pass);
  return { accept: node.gid, pass, ms: performance.now() - t0, steps };
}

function findScreen(app: AppGraph, route: string): Node | null {
  for (const n of app.nodes.values()) {
    if (n.kind === 'screen' && (n.spec as ScreenSpec).route === route) return n;
  }
  return null;
}

// Accepts in scope: those touched by the blast radius of nodes changed since
// `since`, or every accept when no revision bound is given.
export function acceptsInScope(app: AppGraph, root: string, since?: number): Node[] {
  const all = [...app.nodes.values()].filter(n => n.kind === 'accept').sort((a, b) => a.gid.localeCompare(b.gid));
  if (since === undefined) return all;
  const changed = [...new Set(readRevisions(root).filter(e => e.rev > since).map(e => e.gid))];
  const imp = impact(app, changed);
  const scope = new Set([...imp.affected, ...imp.changed]);
  return all.filter(n => {
    // accept is in scope if it changed, references a changed node, or views a changed screen
    if (scope.has(n.gid)) return true;
    const spec = n.spec as AcceptSpec;
    for (const s of spec.steps ?? []) {
      if ('action' in s && s.action) {
        const hit = [...app.nodes.values()].find(x => x.gid === s.action || x.name === s.action);
        if (hit && scope.has(hit.gid)) return true;
      }
      if ('view' in s && s.view) {
        const scr = findScreen(app, s.view);
        if (scr && scope.has(scr.gid)) return true;
      }
    }
    return false;
  });
}

interface VerifyScope { app: AppGraph; accepts: Node[]; lazy: boolean }

// Resolve which accepts to run and which app view to run them against.
// With --since and a fresh edge index, only the affected subgraph is loaded:
// reverse closure finds in-scope accepts, forward closure gathers every node
// they can touch at runtime (actions, entities, screens, handlers, policies).
function scopeForVerify(root: string, since?: number): VerifyScope {
  const rev = readStateRev(root);
  const idx = since !== undefined ? readEdgeIndex(root) : null;
  if (since === undefined || !idx || idx.rev !== rev) {
    const app = loadApp(root);
    return { app, accepts: acceptsInScope(app, root, since), lazy: false };
  }
  const seeds = new Set(readRevisions(root).filter(e => e.rev > since).map(e => e.gid));
  const affected = closure(idx, seeds, 'inc');
  const acceptGids = [...affected].filter(g => idx.nodes[g] === 'accept').sort();
  const needed = closure(idx, acceptGids, 'out');
  // policy nodes targeting in-scope entities/actions are runtime deps found
  // by scan, not spec refs: pull them in via reverse edges to fixpoint
  for (let grew = true; grew;) {
    grew = false;
    for (const g of [...needed]) {
      for (const p of idx.inc[g] ?? []) {
        if (idx.nodes[p] === 'policy' && !needed.has(p)) { needed.add(p); grew = true; }
      }
    }
  }
  const app = loadSubgraph(root, needed);
  const accepts = acceptGids.map(g => app.nodes.get(g)).filter((n): n is Node => !!n);
  return { app, accepts, lazy: true };
}

export async function verifyApp(root: string, opts: { since?: number } = {}): Promise<VerifyResult> {
  const t0 = performance.now();
  const scope = scopeForVerify(root, opts.since);
  const engine = openEngine(root, { dbPath: ':memory:', now: () => VERIFY_NOW, app: scope.app });
  try {
    const receipts: AcceptReceipt[] = [];
    for (const n of scope.accepts) receipts.push(await runAccept(engine, n));
    const verifyMs = performance.now() - t0;
    return {
      rev: scope.app.rev, scoped: opts.since !== undefined, since: opts.since,
      accepts: receipts.length,
      passed: receipts.filter(r => r.pass).length,
      failed: receipts.filter(r => !r.pass).length,
      receipts, verifyMs, lazy: scope.lazy,
    };
  } finally {
    engine.close();
  }
}
