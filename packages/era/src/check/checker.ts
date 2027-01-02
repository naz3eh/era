// Incremental-capable structural checker. Validates the whole graph or the
// subgraph touched since a revision. Every error becomes a compact
// <150-token failure packet: code, node, counterexample, repair hint.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTokens } from '../tokens.ts';
import { findProseKeys, readRevisions, type AppGraph, type Node } from '../graph/store.ts';
import { resolveRef, specRefs, checkBoundary } from '../graph/refs.ts';
import { WHO_RE, policiesByTarget, policiesFor } from '../graph/policies.ts';
import { computeSourceError } from '../runtime/engine.ts';
import { FIELD_TYPES, OPS, type EntitySpec, type PolicySpec, type ActionSpec, type ScreenSpec, type AcceptSpec, type HandlerSpec } from '../graph/types.ts';

export interface CheckError {
  code: string; node: string; message: string;
  counterexample?: unknown; repair?: string;
}

const PRIMITIVE = new Set<string>(FIELD_TYPES);

export function checkApp(app: AppGraph, root = app.root, since?: number): { errors: CheckError[]; checked: number } {
  const errors: CheckError[] = [];
  const err = (code: string, node: string, message: string, extra: Partial<CheckError> = {}) =>
    errors.push({ code, node, message, ...extra });

  // scope: nodes changed since rev, plus their 1-hop neighbors for context
  let scope: Set<string> | null = null;
  if (since !== undefined) {
    const gids = new Set(readRevisions(root).filter(e => e.rev > since).map(e => e.gid));
    scope = new Set(gids);
    for (const gid of gids) {
      const n = app.nodes.get(gid);
      if (!n) continue;
      for (const ref of specRefs(n.kind, n.spec as Record<string, unknown>)) {
        try { const r = resolveRef(app, n.domain, ref); if (r) scope.add(r.gid); } catch { /* reported below */ }
      }
    }
  }
  const inScope = (n: Node) => !scope || scope.has(n.gid);
  const nodes = [...app.nodes.values()].filter(inScope);

  // global checks
  for (const n of nodes) {
    const prose = findProseKeys(n.spec);
    if (prose.length) err('E_COMMENT_PROSE', n.gid, `unenforced comment prose rejected: ${prose.join(', ')}`, { counterexample: prose, repair: 'move intent into accept/policy nodes' });
  }

  // effective HTTP method for an action: explicit method= wins, else derived
  // from the declared mode (reads are GET, mutations are POST).
  const actionMethod = (spec: ActionSpec): string =>
    spec.method ?? (!spec.op || spec.op === 'list' || spec.op === 'get' || spec.compute ? 'GET' : 'POST');

  const byRoute = new Map<string, Node>();
  for (const n of app.nodes.values()) {
    if (n.kind === 'screen') {
      const r = (n.spec as ScreenSpec).route;
      if (byRoute.has(r)) err('E_ROUTE_DUP', n.gid, `route ${r} also used by ${byRoute.get(r)!.gid}`, { counterexample: r, repair: 'give each screen a unique route' });
      byRoute.set(r, n);
    }
  }
  const actionRoutes = new Map<string, Node>();
  for (const n of app.nodes.values()) {
    if (n.kind === 'action') {
      const spec = n.spec as ActionSpec;
      const r = spec.route;
      if (r) {
        const key = `${actionMethod(spec)} ${r}`;
        if (actionRoutes.has(key)) err('E_ROUTE_DUP', n.gid, `route ${key} also used by ${actionRoutes.get(key)!.gid}`, { counterexample: key });
        actionRoutes.set(key, n);
        // screens own GET on their route; a GET action at the same path clashes
        if (actionMethod(spec) === 'GET' && byRoute.has(r)) err('E_ROUTE_CLASH', n.gid, `GET action route ${r} collides with screen ${byRoute.get(r)!.gid}`, { counterexample: r });
      }
    }
  }

  for (const n of nodes) {
    const spec = n.spec as Record<string, unknown>;
    // ref integrity + boundary for every declared ref
    for (const ref of specRefs(n.kind, spec)) {
      let target: Node | null = null;
      try { target = resolveRef(app, n.domain, ref); }
      catch (e) {
        const code = (e as { code?: string }).code === 'E_REF_MISSING' ? 'E_REF_MISSING' : 'E_REF_AMBIGUOUS';
        err(code, n.gid, (e as Error).message, { counterexample: ref });
        continue;
      }
      if (!target) { err('E_REF_MISSING', n.gid, `unknown node "${ref}"`, { counterexample: ref, repair: `create ${ref} or fix the reference` }); continue; }
      const b = checkBoundary(app, n, target);
      if (b) { err(b.code, n.gid, b.message, { counterexample: target.gid, repair: b.repair }); }
    }

    switch (n.kind) {
      case 'entity': checkEntity(app, n, spec as unknown as EntitySpec, err); break;
      case 'policy': checkPolicy(app, n, spec as unknown as PolicySpec, err); break;
      case 'action': checkAction(app, n, spec as unknown as ActionSpec, err); break;
      case 'screen': checkScreen(app, n, spec as unknown as ScreenSpec, err, byRoute); break;
      case 'accept': checkAccept(app, n, spec as unknown as AcceptSpec, err, byRoute); break;
      case 'handler': checkHandler(app, n, spec as unknown as HandlerSpec, err); break;
      case 'loop': {
        const d = (spec as { domain?: string }).domain;
        if (d && !app.domains.has(d)) err('E_DOMAIN_UNKNOWN', n.gid, `loop references unknown domain "${d}"`, { counterexample: d });
        break;
      }
    }
  }

  checkPolicySafety(app, scope, err);

  // domain manifests sanity
  for (const [d, m] of app.domains) {
    for (const e of m.exports) if (!app.nodes.has(`${d}.${e}`)) err('E_EXPORT_MISSING', `${d}.domain`, `exports "${e}" but no such node`, { counterexample: e });
    for (const i of m.imports) if (!app.domains.has(i)) err('E_IMPORT_MISSING', `${d}.domain`, `imports unknown domain "${i}"`, { counterexample: i });
  }

  // dedupe identical diagnostics (generic ref pass + kind-specific pass)
  const seen = new Set<string>();
  const deduped = errors.filter(e => {
    const k = `${e.code}|${e.node}|${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });

  return { errors: deduped, checked: nodes.length };
}

function checkEntity(app: AppGraph, n: Node, spec: EntitySpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void) {
  if (!Array.isArray(spec.fields) || !spec.fields.length) { err('E_ENTITY_FIELDS', n.gid, 'entity needs at least one field', { repair: 'add fields' }); return; }
  const seen = new Set<string>();
  const cols = new Map<string, string>(); // sanitized column -> first field name ('id' is the auto PK)
  cols.set('id', '(primary key)');
  for (const f of spec.fields) {
    if (!f.name || !/^[\w-]+$/.test(f.name)) err('E_FIELD_NAME', n.gid, `bad field name "${f.name}"`, { counterexample: f });
    if (f.name === 'id') err('E_FIELD_NAME', n.gid, 'field "id" is reserved — every entity already has an auto id primary key', { counterexample: f.name, repair: 'rename the field (e.g. uid, extId)' });
    if (seen.has(f.name)) err('E_FIELD_DUP', n.gid, `duplicate field "${f.name}"`, { counterexample: f.name });
    seen.add(f.name);
    if (f.name !== 'id') {
      const col = String(f.name).replace(/[^A-Za-z0-9_]/g, '_');
      const prior = cols.get(col);
      if (prior !== undefined)
        err('E_FIELD_DUP', n.gid, `field "${f.name}" collides with "${prior}" on column "${col}"`, { counterexample: f.name, repair: 'rename one field — columns must be unique after sanitization' });
      else cols.set(col, f.name);
    }
    const t = String(f.type);
    if (PRIMITIVE.has(t)) continue;
    if (t.startsWith('ref:')) {
      let target: Node | null = null;
      try { target = resolveRef(app, n.domain, t.slice(4)); } catch { target = null; }
      if (!target) err('E_FIELD_TYPE', n.gid, `field "${f.name}" refs unknown "${t.slice(4)}"`, { counterexample: t, repair: 'point ref: at an existing entity' });
      else if (target.kind !== 'entity') err('E_FIELD_TYPE', n.gid, `field "${f.name}" refs ${target.gid} which is ${target.kind}, not entity`, { counterexample: t });
      continue;
    }
    // bare type: must resolve to an entity (e.g. owner:user)
    let target: Node | null = null;
    try { target = resolveRef(app, n.domain, t); } catch { target = null; }
    if (!target) err('E_FIELD_TYPE', n.gid, `field "${f.name}" has unknown type "${t}"`, { counterexample: t, repair: `use a primitive type or ref:<entity> (did you mean ref:${t}?)` });
    else if (target.kind !== 'entity') err('E_FIELD_TYPE', n.gid, `field "${f.name}" type "${t}" resolves to ${target.gid} (${target.kind}), not entity`, { counterexample: t });
  }
}

function checkPolicy(app: AppGraph, n: Node, spec: PolicySpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void) {
  if (!WHO_RE.test(spec.who)) err('E_POLICY_WHO', n.gid, `bad who "${spec.who}"`, { counterexample: spec.who, repair: 'use any|auth|owner|role:<name>' });
  for (const o of spec.ops ?? []) if (!OPS.includes(o)) err('E_POLICY_OP', n.gid, `bad op "${o}"`, { counterexample: o });
  let t: Node | null = null;
  try { t = resolveRef(app, n.domain, spec.target); } catch { t = null; }
  if (t && t.kind !== 'entity' && t.kind !== 'action') err('E_POLICY_TARGET', n.gid, `policy target ${t.gid} is ${t.kind}; policies target entities or actions`, { counterexample: spec.target });
  if (spec.who === 'owner' && t?.kind === 'entity') {
    const fields = (t.spec as EntitySpec).fields ?? [];
    if (!fields.some(f => f.name === 'owner')) err('E_POLICY_OWNER_FIELD', n.gid, `who=owner but ${t.gid} has no "owner" field`, { counterexample: 'owner', repair: 'add an owner field or change who' });
  }
}

// Policies are OR-ed, so some combinations grant more than they seem to, and
// Era cannot filter rows inside handlers or compute. Flag each one that cannot
// be shown to be safe. owner plus role:x is safe: the runtime gives owners
// their own rows and that role all rows.
function checkPolicySafety(app: AppGraph, scope: Set<string> | null, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void) {
  const byTarget = policiesByTarget(app);
  const unsafe = (node: string, involved: string[], message: string, counterexample: unknown, repair: string) => {
    if (!scope || [node, ...involved].some(g => scope.has(g))) err('E_POLICY_UNSAFE', node, message, { counterexample, repair });
  };
  // any or auth next to a narrower rule makes the narrower one pointless
  const overlap = (hits: { who: string; gid: string }[], what: string) => {
    const broad = hits.find(h => h.who === 'any') ?? hits.find(h => h.who === 'auth');
    const narrow = broad && hits.find(h => h.who !== broad.who);
    if (!broad || !narrow) return;
    unsafe(narrow.gid, hits.map(h => h.gid), `who=${narrow.who} on ${what} has no effect, because ${broad.gid} allows who=${broad.who}`,
      [broad.who, narrow.who], 'keep one of the two, or split their ops');
  };
  for (const [gid, policies] of byTarget) {
    if (app.nodes.get(gid)?.kind !== 'entity') continue;
    for (const op of OPS) {
      overlap(policies.filter(p => ((p.spec as PolicySpec).ops ?? []).includes(op)).map(p => ({ who: (p.spec as PolicySpec).who, gid: p.gid })), `${gid} ${op}`);
    }
  }
  const node = (domain: string, ref?: string): Node | null => {
    try { return ref ? resolveRef(app, domain, ref) : null; } catch { return null; }
  };
  for (const n of app.nodes.values()) {
    if (n.kind !== 'action') continue;
    const spec = n.spec as ActionSpec;
    const entity = node(n.domain, spec.entity);
    const hits = policiesFor(app, n, entity, byTarget);
    if (hits[0]?.scope === 'action') overlap(hits, n.gid);
    const owner = hits.find(h => h.who === 'owner');
    const custom = spec.compute ? 'compute' : spec.handler ? 'handler' : null;
    if (owner && custom) {
      unsafe(n.gid, [owner.gid], `who=owner cannot filter rows in a ${custom} action, so any signed-in caller gets its full result`, 'owner',
        custom === 'compute' ? 'use policy=auth with an owner-filtered list action as the compute source' : 'use policy=auth and filter by ctx.user.id in the handler');
    } else if (owner?.scope === 'action' && (!scope || scope.has(n.gid) || scope.has(owner.gid)) && entity?.kind === 'entity' && !(entity.spec as EntitySpec).fields?.some(f => f.name === 'owner')) {
      err('E_POLICY_OWNER_FIELD', n.gid, `who=owner but ${entity.gid} has no "owner" field`, { counterexample: 'owner', repair: 'add an owner field or change who' });
    }
    // compute over an entity skips the entity's policies
    const source = spec.compute ? node(n.domain, spec.compute.source) : null;
    const covered = hits.length && (hits[0].scope === 'action' || entity?.gid === source?.gid);
    if (source?.kind !== 'entity' || covered) continue;
    const reads = (byTarget.get(source.gid) ?? []).filter(p => ((p.spec as PolicySpec).ops ?? []).some(o => o === 'read' || o === 'list'));
    if (reads.length && !reads.some(p => (p.spec as PolicySpec).who === 'any')) {
      const who = (reads[0].spec as PolicySpec).who;
      unsafe(n.gid, [source.gid, ...reads.map(p => p.gid)], `public compute reads every row of ${source.gid}, which allows only who=${who}`, who,
        'set policy= on this action, or use a list action as its source');
    }
  }
}

function checkAction(app: AppGraph, n: Node, spec: ActionSpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void) {
  const modes = [spec.op, spec.handler, spec.compute].filter(Boolean).length;
  if (modes === 0) err('E_ACTION_MODE', n.gid, 'action needs op=, handler=, or compute=', { repair: 'declare one mode' });
  if (modes > 1) err('E_ACTION_MODE', n.gid, 'action declares multiple modes (op/handler/compute)', { counterexample: { op: spec.op, handler: spec.handler, compute: !!spec.compute }, repair: 'declare exactly one' });
  if (spec.op) {
    if (!['list', 'get', 'create', 'update', 'delete'].includes(spec.op)) err('E_ACTION_OP', n.gid, `bad op "${spec.op}"`);
    if (!spec.entity) err('E_ACTION_ENTITY', n.gid, `crud op=${spec.op} needs entity=`, { repair: 'set entity=<entity gid>' });
    else {
      let e: Node | null = null;
      try { e = resolveRef(app, n.domain, spec.entity); } catch { e = null; }
      if (e && e.kind !== 'entity') err('E_ACTION_ENTITY', n.gid, `entity= points to ${e.gid} (${e.kind})`, { counterexample: spec.entity });
    }
  }
  if (spec.handler) {
    let h: Node | null = null;
    try { h = resolveRef(app, n.domain, spec.handler); } catch { h = null; }
    if (!h) err('E_REF_MISSING', n.gid, `handler "${spec.handler}" unresolved`, { counterexample: spec.handler });
    else if (h.kind !== 'handler') err('E_ACTION_HANDLER', n.gid, `handler= points to ${h.gid} (${h.kind})`, { counterexample: spec.handler });
  }
  if (spec.compute?.source) {
    const bad = computeSourceError(app, n);
    if (bad) err('E_COMPUTE_SOURCE', n.gid, bad, { counterexample: spec.compute.source, repair: 'use an entity, or a list or compute action' });
  }
  if (spec.policy && typeof spec.policy === 'string' && !WHO_RE.test(spec.policy)) {
    let p: Node | null = null;
    try { p = resolveRef(app, n.domain, spec.policy); } catch { p = null; }
    if (p?.kind !== 'policy') err('E_POLICY_REF', n.gid, p ? `policy= points to ${p.gid} (${p.kind})` : `policy ref "${spec.policy}" unresolved`, { counterexample: spec.policy, repair: 'use any|auth|owner|role:<name> or a policy node' });
  }
}

function checkScreen(app: AppGraph, n: Node, spec: ScreenSpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void, byRoute: Map<string, Node>) {
  void byRoute;
  if (!spec.route?.startsWith('/')) err('E_SCREEN_ROUTE', n.gid, `screen route must start with /, got "${spec.route}"`, { counterexample: spec.route });
  if (!Array.isArray(spec.blocks) || !spec.blocks.length) { err('E_SCREEN_BLOCKS', n.gid, 'screen needs at least one block', { repair: 'add list/form/detail/text blocks' }); return; }
  for (const [i, b] of spec.blocks.entries()) {
    if (!['text', 'list', 'form', 'detail'].includes(b.type)) { err('E_SCREEN_BLOCK', n.gid, `bad block type "${b.type}" at index ${i}`, { counterexample: b }); continue; }
    if (b.type === 'text') { if (!b.content) err('E_SCREEN_BLOCK', n.gid, `text block ${i} needs content`); continue; }
    if ((b.type === 'list' || b.type === 'detail') && b.action) {
      let a: Node | null = null;
      try { a = resolveRef(app, n.domain, b.action); } catch { a = null; }
      if (!a) err('E_REF_MISSING', n.gid, `block ${i} action "${b.action}" unresolved`, { counterexample: b.action });
      else if (a.kind !== 'action') err('E_SCREEN_ACTION', n.gid, `block ${i} action ${a.gid} is ${a.kind}`, { counterexample: b.action });
      else {
        const op = (a.spec as ActionSpec).op;
        if (b.type === 'list' && op && !['list'].includes(op)) err('E_SCREEN_ACTION', n.gid, `list block bound to op=${op} action ${a.gid}`, { counterexample: b.action, repair: 'bind list blocks to op=list actions' });
        if (b.type === 'detail' && op && op === 'list') err('E_SCREEN_ACTION', n.gid, `detail block bound to op=list action ${a.gid}`, { counterexample: b.action });
      }
    }
    if (b.type === 'form') {
      if (!b.name) err('E_SCREEN_FORM', n.gid, `form block ${i} needs name`);
      let a: Node | null = null;
      if (b.action) { try { a = resolveRef(app, n.domain, b.action); } catch { a = null; } }
      if (b.action && !a) err('E_REF_MISSING', n.gid, `form action "${b.action}" unresolved`, { counterexample: b.action });
      if (a?.kind === 'action') {
        const op = (a.spec as ActionSpec).op;
        if (op && !['create', 'update'].includes(op)) err('E_SCREEN_FORM', n.gid, `form bound to op=${op} action ${a.gid}; forms need create/update`, { counterexample: b.action });
      }
      if (Array.isArray(b.fields)) {
        for (const f of b.fields) {
          const fname = typeof f === 'string' ? f : (f as { name?: string }).name;
          if (!fname) err('E_SCREEN_FORM', n.gid, `form ${b.name} has unnamed field`, { counterexample: f });
        }
      }
    }
  }
}

function checkAccept(app: AppGraph, n: Node, spec: AcceptSpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void, byRoute: Map<string, Node>) {
  if (!Array.isArray(spec.steps) || !spec.steps.length) { err('E_ACCEPT_STEPS', n.gid, 'accept needs at least one step', { repair: 'add call/expect steps' }); return; }
  for (const [i, s] of spec.steps.entries()) {
    if (s.do === 'call' || (s.do === 'expect' && 'action' in s && s.action)) {
      const aid = s.do === 'call' ? s.action : (s as { action: string }).action;
      let a: Node | null = null;
      try { a = resolveRef(app, n.domain, aid); } catch { a = null; }
      if (!a) err('E_REF_MISSING', n.gid, `step ${i} action "${aid}" unresolved`, { counterexample: aid });
      else if (a.kind !== 'action') err('E_ACCEPT_ACTION', n.gid, `step ${i} "${aid}" is ${a.kind}, not action`, { counterexample: aid });
    }
    if (s.do === 'expect' && 'view' in s && s.view) {
      if (!byRoute.has(s.view)) err('E_ACCEPT_VIEW', n.gid, `step ${i} view "${s.view}" matches no screen route`, { counterexample: s.view, repair: 'add a screen at that route or fix the route' });
      if (s.form) {
        const scr = byRoute.get(s.view);
        const hasForm = scr && (scr.spec as ScreenSpec).blocks?.some(b => b.type === 'form' && b.name === s.form);
        if (!hasForm) err('E_ACCEPT_FORM', n.gid, `step ${i} expects form "${s.form}" on ${s.view} but screen lacks it`, { counterexample: s.form });
      }
    }
    if (s.do === 'expect' && 'status' in s && typeof s.status !== 'number') err('E_ACCEPT_STATUS', n.gid, `step ${i} status must be a number`);
  }
}

function checkHandler(app: AppGraph, n: Node, spec: HandlerSpec, err: (c: string, nd: string, m: string, x?: Partial<CheckError>) => void) {
  void app;
  const p = join(app.root, spec.file);
  if (!existsSync(p)) { err('E_HANDLER_FILE', n.gid, `handler file "${spec.file}" not found`, { counterexample: spec.file, repair: 'create the .ts handler or fix file=' }); return; }
  const src = readFileSync(p, 'utf8');
  const entry = spec.entry ?? 'handle';
  const re = new RegExp(`export\\s+(async\\s+)?(function|const|let)\\s+${entry}\\b`);
  if (!re.test(src)) err('E_HANDLER_ENTRY', n.gid, `handler must export "${entry}"`, { counterexample: entry, repair: `export function ${entry}(input, ctx)` });
  for (const m of src.matchAll(/import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/g)) {
    const spec_ = m[1];
    if (spec_ === 'node:sqlite' || spec_.startsWith('@era/') || spec_.includes('/graph/') || spec_.includes('/store'))
      err('E_HANDLER_IMPORT', n.gid, `handler imports framework internal "${spec_}"; use the handler ctx (ctx.db/ctx.user/ctx.now/ctx.callAction) instead`, { counterexample: spec_, repair: 'declare effects and use the handler ctx' });
  }
  for (const e of spec.effects ?? []) if (!['db.read', 'db.write', 'http', 'clock'].includes(e)) err('E_HANDLER_EFFECT', n.gid, `bad effect "${e}"`, { counterexample: e });
}

// ---- failure packets (<150 tokens) ----
export function packet(e: CheckError): string {
  const parts = [`${e.code} ${e.node}: ${e.message}`];
  if (e.counterexample !== undefined) parts.push(`ce=${JSON.stringify(e.counterexample)}`);
  if (e.repair) parts.push(`fix: ${e.repair}`);
  let text = parts.join(' | ');
  if (countTokens(text) > 140) text = `${e.code} ${e.node}: ${e.message.slice(0, 80)} | fix: ${e.repair ?? 'inspect node'}`;
  return text;
}
