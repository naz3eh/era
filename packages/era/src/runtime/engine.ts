// Era runtime engine: zero-dependency full-stack execution over the domain
// graph. Backed by node:sqlite, serves three consumers:
//   - HTTP/SSR server (serve.ts)
//   - headless verify simulator (verify.ts) with seeded db + frozen clock
//   - MCP tool surface (mcp.ts) for end-user agents
// Custom logic lives in pure .ts handlers invoked with a declared ctx; they
// never import framework internals.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GraphError, loadApp, type AppGraph, type Node } from '../graph/store.ts';
import { resolveRef } from '../graph/refs.ts';
import { crudOf, policiesFor } from '../graph/policies.ts';
import {
  FIELD_TYPES, type ActionSpec, type ComputeSpec, type EntitySpec,
  type EntityField, type ScreenSpec, type HandlerSpec,
} from '../graph/types.ts';

export interface UserCtx { id: number; role: string | null; entity: string | null }
export interface CallCtx { user?: UserCtx | null; as?: string }
export interface CallResult { status: number; body: unknown }

export interface Db {
  all(sql: string, params?: unknown[]): Record<string, unknown>[];
  get(sql: string, params?: unknown[]): Record<string, unknown> | undefined;
  run(sql: string, params?: unknown[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface Engine {
  root: string;
  app: AppGraph;
  db: DatabaseSync;
  raw: Db;
  now: () => Date;
  reload(): void;
  close(): void;
}

const PRIMS = new Set<string>(FIELD_TYPES);
const ident = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_');
export const tableName = (domain: string, name: string) => ident(`${domain}_${name}`);

interface FieldPlan { name: string; col: string; sql: string; refTable?: string }

function sqlTypeFor(field: EntityField, app: AppGraph, domain: string): { sql: string; refTable?: string } {
  const t = String(field.type);
  if (PRIMS.has(t)) {
    return { sql: t === 'int' ? 'INTEGER' : t === 'float' ? 'REAL' : t === 'bool' ? 'INTEGER' : 'TEXT' };
  }
  const ref = t.startsWith('ref:') ? t.slice(4) : t;
  const target = resolveRef(app, domain, ref);
  if (target?.kind === 'entity') return { sql: 'INTEGER', refTable: tableName(target.domain, target.name) };
  return { sql: 'TEXT' }; // unresolved refs degrade to text; checker reports the error
}

export function openEngine(root: string, opts: { dbPath?: string; now?: () => Date; app?: AppGraph } = {}): Engine {
  const app = opts.app ?? loadApp(root);
  const dbPath = opts.dbPath ?? join(root, '.era', 'app.db');
  if (dbPath !== ':memory:') mkdirSync(join(root, '.era'), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  const raw: Db = {
    all: (sql, params = []) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[],
    get: (sql, params = []) => db.prepare(sql).get(...(params as never[])) as Record<string, unknown> | undefined,
    run: (sql, params = []) => db.prepare(sql).run(...(params as never[])) as { changes: number; lastInsertRowid: number | bigint },
  };
  const engine: Engine = {
    root, app, db, raw,
    now: opts.now ?? (() => new Date()),
    reload() { engine.app = loadApp(root); },
    close() { db.close(); },
  };
  ensureSchema(engine);
  return engine;
}

// Create/upgrade tables for every entity node. Idempotent (IF NOT EXISTS).
export function ensureSchema(engine: Engine): void {
  for (const n of engine.app.nodes.values()) {
    if (n.kind !== 'entity') continue;
    const spec = n.spec as EntitySpec;
    const t = tableName(n.domain, n.name);
    const cols: string[] = ['id INTEGER PRIMARY KEY AUTOINCREMENT'];
    const plans: FieldPlan[] = [];
    const colNames = new Set<string>(['id']);
    for (const f of spec.fields ?? []) {
      const col = ident(f.name);
      if (colNames.has(col))
        throw new GraphError('E_FIELD_DUP', `${n.gid}: field "${f.name}" collides on column "${col}" ("id" is reserved)`, { gid: n.gid, repair: 'run era check — rename the field' });
      colNames.add(col);
      const { sql, refTable } = sqlTypeFor(f, engine.app, n.domain);
      cols.push(`${col} ${sql}`);
      plans.push({ name: f.name, col, sql, refTable });
    }
    engine.db.exec(`CREATE TABLE IF NOT EXISTS ${t} (${cols.join(', ')})`);
    // additive column migration for fields added after first build
    const existing = new Set(
      (engine.raw.all(`PRAGMA table_info(${t})`) as { name: string }[]).map(r => r.name),
    );
    for (const p of plans) {
      if (!existing.has(p.col)) engine.db.exec(`ALTER TABLE ${t} ADD COLUMN ${p.col} ${p.sql}`);
    }
  }
}

// ---- users / auth context ----
export function findUserEntity(app: AppGraph): Node | null {
  const hits = [...app.nodes.values()].filter(n => n.kind === 'entity' && n.name === 'user');
  return hits.length === 1 ? hits[0] : null;
}

export function resolveUser(engine: Engine, idOrEmail: unknown): UserCtx | null {
  if (idOrEmail === undefined || idOrEmail === null || idOrEmail === '') return null;
  const ue = findUserEntity(engine.app);
  if (!ue) return { id: Number(idOrEmail), role: null, entity: null };
  const t = tableName(ue.domain, ue.name);
  const row = typeof idOrEmail === 'number' || /^\d+$/.test(String(idOrEmail))
    ? engine.raw.get(`SELECT * FROM ${t} WHERE id = ?`, [Number(idOrEmail)])
    : engine.raw.get(`SELECT * FROM ${t} WHERE email = ?`, [String(idOrEmail)]);
  if (!row) return null;
  return { id: Number(row.id), role: (row.role as string) ?? null, entity: ue.gid };
}

// ---- policies ----
// who semantics:
//   any    -> public
//   auth   -> any authenticated caller
//   owner  -> caller must own the row (reads: row filtered downstream;
//             writes: row/input owner must equal caller id)
//   role:x -> caller's role field must equal x
export function whoAllows(who: string, ctx: CallCtx, row?: Record<string, unknown> | null, input?: Record<string, unknown>): boolean {
  switch (who) {
    case 'any': return true;
    case 'auth': return !!ctx.user;
    case 'owner': {
      if (!ctx.user) return false;
      if (row) return row.owner != null && Number(row.owner) === ctx.user.id;
      if (input && input.owner !== undefined) return Number(input.owner) === ctx.user.id;
      return true; // list/get: allowed; rows are owner-filtered downstream
    }
    default:
      if (who.startsWith('role:')) return ctx.user?.role === who.slice(5);
      return false;
  }
}

// ownerScoped: the caller got in only as an owner, so reads must be limited
// to rows they own.
interface Authz { deny: CallResult | null; ownerScoped: boolean }

function authorize(engine: Engine, action: Node, entity: Node | null, ctx: CallCtx, input: Record<string, unknown>): Authz {
  const hits = policiesFor(engine.app, action, entity);
  const crud = crudOf(action.spec as ActionSpec);
  if (!hits.length) {
    // default: reads public, writes require a declared policy
    if (crud === 'read' || crud === 'list') return { deny: null, ownerScoped: false };
    return { deny: { status: 403, body: { error: 'E_POLICY_DENY', message: `${action.gid}: no policy covers ${crud}; writes require a declared policy`, node: action.gid } }, ownerScoped: false };
  }
  const row = (crud === 'update' || crud === 'delete') && entity ? peekRow(engine, entity, input) : null;
  const granted = hits.filter(h => whoAllows(h.who, ctx, row, input));
  // Scope by the policies that let THIS caller in, not by every policy that
  // exists: an admin policy must not unlock the rows of other owners.
  if (granted.length) return { deny: null, ownerScoped: granted.every(h => h.who === 'owner') };
  return { deny: { status: 403, body: { error: 'E_POLICY_DENY', message: `${action.gid}: policy denies ${crud} for this caller`, node: action.gid } }, ownerScoped: false };
}

function peekRow(engine: Engine, entity: Node, input: Record<string, unknown>): Record<string, unknown> | null {
  const t = tableName(entity.domain, entity.name);
  const id = input.id ?? input[`${entity.name}Id`];
  if (id === undefined) return null;
  return engine.raw.get(`SELECT * FROM ${t} WHERE id = ?`, [Number(id)]) ?? null;
}

function entityNode(engine: Engine, app: AppGraph, domain: string, spec: ActionSpec): Node | null {
  if (!spec.entity) return null;
  try { return resolveRef(app, domain, spec.entity); } catch { return null; }
}

// ---- CRUD execution ----
function coerceForField(f: EntityField, v: unknown): unknown {
  if (v === null || v === undefined) return v;
  const t = String(f.type);
  if (PRIMS.has(t)) {
    // browsers send a ticked checkbox as the text "on"
    if (t === 'bool') return typeof v === 'string' && /^(on|true)$/i.test(v.trim()) ? 1 : Number(v) ? 1 : 0;
    if (t === 'int' || t === 'float') return Number(v);
    return String(v);
  }
  return Number(v); // entity ref -> row id
}

// A required field needs a value the column can hold: not null, blank text, or
// a number that did not parse. A blank bool is an unticked checkbox.
function requiredError(action: Node, fields: EntityField[], values: Record<string, unknown>): CallResult | null {
  const bad = fields.filter(f => {
    if (!f.required) return false;
    const v = values[f.name];
    if (v === null || v === undefined) return true;
    if (f.type === 'bool') return false;
    return (typeof v === 'string' && !v.trim()) || Number.isNaN(coerceForField(f, v));
  }).map(f => f.name);
  if (!bad.length) return null;
  return { status: 400, body: { error: 'E_REQUIRED', message: `${action.gid}: missing or invalid required field${bad.length > 1 ? 's' : ''}: ${bad.join(', ')}`, fields: bad } };
}

function crud(engine: Engine, action: Node, spec: ActionSpec, input: Record<string, unknown>, ctx: CallCtx): CallResult {
  const ent = entityNode(engine, engine.app, action.domain, spec);
  if (!ent || ent.kind !== 'entity') return { status: 500, body: { error: 'E_ACTION_ENTITY', message: `${action.gid}: entity unresolved` } };
  const es = ent.spec as EntitySpec;
  const t = tableName(ent.domain, ent.name);
  const plans = (es.fields ?? []).map(f => ({ f, col: ident(f.name), ref: sqlTypeFor(f, engine.app, ent.domain) }));
  const op = spec.op!;
  const authz = authorize(engine, action, ent, ctx, input);
  if (authz.deny) return authz.deny;
  // owner-scoped creates attribute the row to the caller when unset
  if (op === 'create' && ctx.user && input.owner === undefined && plans.some(p => p.f.name === 'owner'))
    input = { ...input, owner: ctx.user.id };

  const ownerCol = plans.find(p => p.f.name === 'owner')?.col;
  const whereEq = (ownerScoped = false) => {
    const clauses: string[] = []; const params: unknown[] = [];
    for (const [k, v] of Object.entries(input)) {
      if (k === 'id' || k === '_user' || k === 'as') continue;
      const plan = plans.find(p => p.col === ident(k) || p.f.name === k);
      if (!plan) continue;
      clauses.push(`${plan.col} = ?`);
      params.push(coerceForField(plan.f, v));
    }
    if (ownerScoped) {
      // in SQL, so LIMIT counts only the caller's rows
      clauses.push(ownerCol ? `${ownerCol} = ?` : '0');
      if (ownerCol) params.push(ctx.user!.id);
    }
    return { clauses, sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
  };

  switch (op) {
    case 'list': {
      const { sql, params } = whereEq(authz.ownerScoped);
      const limit = Number(input.limit ?? input._limit ?? 100);
      const rows = engine.raw.all(`SELECT * FROM ${t}${sql} ORDER BY id LIMIT ?`, [...params, limit]);
      return { status: 200, body: { rows, count: rows.length } };
    }
    case 'get': {
      const id = input.id ?? input[`${ent.name}Id`];
      // by id, someone else's row is a 403; without one, look only at own rows
      const { clauses, sql, params } = whereEq(authz.ownerScoped && id === undefined);
      const row = id !== undefined
        ? engine.raw.get(`SELECT * FROM ${t} WHERE ${['id = ?', ...clauses].join(' AND ')}`, [Number(id), ...params])
        : engine.raw.get(`SELECT * FROM ${t}${sql} LIMIT 1`, params);
      if (row && authz.ownerScoped && !whoAllows('owner', ctx, row))
        return { status: 403, body: { error: 'E_POLICY_DENY', message: `${action.gid}: row not owned by caller` } };
      return row ? { status: 200, body: row } : { status: 404, body: { error: 'E_NOT_FOUND', id } };
    }
    case 'create': {
      const values = Object.fromEntries(plans.map(p => [p.f.name, input[p.f.name] ?? (p.f as { default?: unknown }).default]));
      const invalid = requiredError(action, es.fields ?? [], values);
      if (invalid) return invalid;
      const cols: string[] = []; const vals: unknown[] = []; const ph: string[] = [];
      for (const p of plans) {
        const v = values[p.f.name];
        if (v === undefined) continue;
        cols.push(p.col); ph.push('?'); vals.push(coerceForField(p.f, v));
      }
      if (!cols.length) return { status: 400, body: { error: 'E_EMPTY_CREATE', message: 'no fields supplied' } };
      const r = engine.raw.run(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${ph.join(',')})`, vals);
      const row = engine.raw.get(`SELECT * FROM ${t} WHERE id = ?`, [Number(r.lastInsertRowid)]);
      return { status: 201, body: row };
    }
    case 'update': {
      const id = input.id ?? input[`${ent.name}Id`];
      if (id === undefined) return { status: 400, body: { error: 'E_UPDATE_ID', message: 'update needs id' } };
      const sets: string[] = []; const vals: unknown[] = [];
      for (const p of plans) {
        if (!(p.f.name in input)) continue;
        sets.push(`${p.col} = ?`); vals.push(coerceForField(p.f, input[p.f.name]));
      }
      if (!sets.length) return { status: 400, body: { error: 'E_EMPTY_UPDATE' } };
      // an update may leave a required field out, but not blank it
      const invalid = requiredError(action, (es.fields ?? []).filter(f => f.name in input), input);
      if (invalid) return invalid;
      vals.push(Number(id));
      engine.raw.run(`UPDATE ${t} SET ${sets.join(', ')} WHERE id = ?`, vals);
      const row = engine.raw.get(`SELECT * FROM ${t} WHERE id = ?`, [Number(id)]);
      return row ? { status: 200, body: row } : { status: 404, body: { error: 'E_NOT_FOUND', id } };
    }
    case 'delete': {
      const id = input.id ?? input[`${ent.name}Id`];
      if (id === undefined) return { status: 400, body: { error: 'E_DELETE_ID', message: 'delete needs id' } };
      const r = engine.raw.run(`DELETE FROM ${t} WHERE id = ?`, [Number(id)]);
      return { status: r.changes ? 200 : 404, body: { deleted: Number(r.changes) } };
    }
  }
  return { status: 500, body: { error: 'E_ACTION_OP' } };
}

// ---- compute actions ----
// Why an action's compute source cannot be used, or null if it can. Only list
// and compute actions are safe to read from: the rest write, run custom code,
// or return a single row.
export function computeSourceError(app: AppGraph, action: Node): string | null {
  const path = [action.gid];
  for (let cur = action; ;) {
    const ref = (cur.spec as ActionSpec).compute?.source;
    let src: Node | null = null;
    try { src = ref ? resolveRef(app, cur.domain, ref) : null; } catch { /* reported as E_REF_* */ }
    if (!src || src.kind === 'entity') return null;
    if (src.kind !== 'action') return `compute source ${src.gid} is ${src.kind}`;
    const s = src.spec as ActionSpec;
    if (!s.compute && (s.handler || s.op !== 'list')) return `compute source ${src.gid} is not a list or compute action`;
    if (path.includes(src.gid)) return `compute source loops: ${[...path, src.gid].join(' -> ')}`;
    path.push(src.gid);
    cur = src;
  }
}

// $name and $name.field.path substitution against call-scoped vars.
export function substitute(v: unknown, vars: Record<string, unknown>): unknown {
  if (typeof v === 'string' && v.startsWith('$') && v.length > 1) {
    const parts = v.slice(1).split('.');
    let cur: unknown = vars[parts[0]];
    for (const p of parts.slice(1)) cur = (cur as Record<string, unknown> | null)?.[p];
    return cur === undefined ? v : cur;
  }
  return v;
}

function computeRows(rows: Record<string, unknown>[], spec: ComputeSpec, vars: Record<string, unknown>): Record<string, unknown>[] {
  let out = rows;
  for (const [k, v] of Object.entries(spec.filter ?? {})) {
    const want = substitute(v, vars);
    out = out.filter(r => r[k] === want || String(r[k]) === String(want));
  }
  if (spec.groupBy || spec.aggregate?.length) {
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of out) {
      const key = spec.groupBy ? String(r[spec.groupBy]) : '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    const result: Record<string, unknown>[] = [];
    for (const [key, rs] of groups) {
      const row: Record<string, unknown> = spec.groupBy ? { [spec.groupBy]: isNaN(Number(key)) ? key : Number(key) } : {};
      for (const a of spec.aggregate ?? []) {
        const vals = a.field ? rs.map(r => Number(r[a.field!]) || 0) : rs.map(() => 1);
        const sum = vals.reduce((x, y) => x + y, 0);
        row[a.as] = a.fn === 'count' ? vals.length
          : a.fn === 'sum' ? sum
          : a.fn === 'avg' ? (vals.length ? sum / vals.length : 0)
          : a.fn === 'min' ? Math.min(...vals)
          : Math.max(...vals);
      }
      result.push(row);
    }
    out = result;
  }
  if (spec.limit) out = out.slice(0, spec.limit);
  return out;
}

async function runCompute(engine: Engine, action: Node, spec: ComputeSpec, input: Record<string, unknown>, ctx: CallCtx, vars: Record<string, unknown>): Promise<CallResult> {
  let rows: Record<string, unknown>[] = [];
  if (spec.source) {
    let src: Node | null = null;
    try { src = resolveRef(engine.app, action.domain, spec.source); } catch { src = null; }
    if (!src) return { status: 500, body: { error: 'E_COMPUTE_SOURCE', message: `unresolved source ${spec.source}` } };
    if (src.kind === 'entity') {
      const t = tableName(src.domain, src.name);
      rows = engine.raw.all(`SELECT * FROM ${t} ORDER BY id`);
    } else {
      const bad = computeSourceError(engine.app, action);
      if (bad) return { status: 500, body: { error: 'E_COMPUTE_SOURCE', message: `${action.gid}: ${bad}` } };
      // The source runs as the same caller, under its own policies, so an
      // owner-filtered list stays filtered. limit -1 means every row.
      const r = await callAction(engine, src.gid, (src.spec as ActionSpec).op === 'list' ? { limit: -1 } : {}, ctx);
      if (r.status >= 400) return r;
      rows = (r.body as { rows: Record<string, unknown>[] }).rows;
    }
  }
  // call input doubles as runtime equality filters (e.g. ?date= for availability)
  const dynFilter: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (k.startsWith('_') || k === 'as' || k === 'id') continue;
    dynFilter[k] = substitute(v, vars);
  }
  const merged: ComputeSpec = { ...spec, filter: { ...(spec.filter ?? {}), ...dynFilter } };
  const out = computeRows(rows, merged, vars);
  return { status: 200, body: { rows: out, count: out.length } };
}

// ---- handlers (pure TS escape hatch) ----
// Handler output must survive JSON.stringify: sqlite helpers can yield
// bigint (lastInsertRowid, huge ints) which would 500 the response.
function jsonSafe(v: unknown): unknown {
  if (typeof v === 'bigint') return v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER ? Number(v) : v.toString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v; // Date etc: JSON.stringify handles natively
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = jsonSafe(x);
    return o;
  }
  return v;
}

async function runHandler(engine: Engine, action: Node, spec: ActionSpec, input: Record<string, unknown>, ctx: CallCtx): Promise<CallResult> {
  let href: Node | null = null;
  try { href = resolveRef(engine.app, action.domain, spec.handler!); } catch { href = null; }
  if (!href || href.kind !== 'handler') return { status: 500, body: { error: 'E_ACTION_HANDLER', message: 'handler unresolved' } };
  const hspec = href.spec as HandlerSpec;
  const file = join(engine.root, hspec.file);
  if (!existsSync(file)) return { status: 500, body: { error: 'E_HANDLER_FILE', message: `missing ${hspec.file}` } };
  const mod = await import(pathToFileURL(file).href);
  const fn = mod[hspec.entry ?? 'handle'];
  if (typeof fn !== 'function') return { status: 500, body: { error: 'E_HANDLER_ENTRY', message: `no export "${hspec.entry ?? 'handle'}"` } };
  const hctx = {
    input, user: ctx.user ?? null, now: engine.now,
    app: engine.app,
    db: engine.raw,
    callAction: (gid: string, inp: Record<string, unknown>) => callAction(engine, gid, inp, ctx),
    // typed-error shorthand: return ctx.fail(401, 'E_LOGIN_DENIED', 'bad credentials')
    fail: (status: number, error: string, message?: string) => ({ status, body: { error, message } }),
  };
  let out: unknown;
  try {
    out = await fn(input, hctx);
  } catch (e) {
    return { status: 500, body: { error: 'E_HANDLER', message: `${hspec.entry ?? 'handle'} threw: ${(e as Error).message}` } };
  }
  const safe = jsonSafe(out);
  if (safe && typeof safe === 'object' && typeof (safe as { status?: unknown }).status === 'number') return safe as CallResult;
  return { status: 200, body: (safe ?? { ok: true }) as Record<string, unknown> };
}

// ---- top-level action dispatch ----
export async function callAction(engine: Engine, gidOrName: string, input: Record<string, unknown> = {}, ctx: CallCtx = {}, vars: Record<string, unknown> = {}): Promise<CallResult> {
  let node = engine.app.nodes.get(gidOrName);
  if (!node) {
    const hits = [...engine.app.nodes.values()].filter(n => n.gid === gidOrName || n.name === gidOrName || `${n.domain}.${n.name}` === gidOrName);
    if (hits.length === 1) node = hits[0];
  }
  if (!node || node.kind !== 'action') return { status: 404, body: { error: 'E_ACTION_MISSING', message: `no action "${gidOrName}"` } };
  const spec = node.spec as ActionSpec;
  const clean = { ...input };
  for (const k of Object.keys(clean)) clean[k] = substitute(clean[k], vars);
  const ent = spec.entity ? entityNode(engine, engine.app, node.domain, spec) : null;
  const authz = authorize(engine, node, ent, ctx, clean);
  if (authz.deny) return authz.deny;
  // mode precedence matches `era fix` auto-repair: compute is the most
  // specific declaration, then handler, then crud op — so a multi-mode
  // action still executes the behavior the author most likely meant.
  if (spec.compute) return runCompute(engine, node, spec.compute, clean, ctx, vars);
  if (spec.handler) return runHandler(engine, node, spec, clean, ctx);
  if (spec.op) return crud(engine, node, spec, clean, ctx);
  return { status: 500, body: { error: 'E_ACTION_MODE', message: `${node.gid}: no op/handler/compute` } };
}

// ---- screen rendering (SSR + a11y tree) ----
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export async function renderScreen(engine: Engine, screen: Node, ctx: CallCtx = {}, vars: Record<string, unknown> = {}): Promise<{ html: string; a11y: string }> {
  const spec = screen.spec as ScreenSpec;
  const parts: string[] = [];
  const a11y: string[] = [`screen ${screen.gid} route=${spec.route}`];
  for (const b of spec.blocks ?? []) {
    if (b.type === 'text') { parts.push(`<p>${esc(b.content)}</p>`); a11y.push(`text: ${b.content}`); continue; }
    if (b.type === 'list' && b.action) {
      const r = await callAction(engine, b.action, {}, ctx, vars);
      const rows = ((r.body as { rows?: Record<string, unknown>[] })?.rows ?? []) as Record<string, unknown>[];
      const fields = b.fields?.length ? b.fields : rows[0] ? Object.keys(rows[0]).filter(k => k !== 'id') : [];
      parts.push('<table>');
      if (fields.length) parts.push(`<thead><tr>${fields.map(f => `<th>${esc(f)}</th>`).join('')}</tr></thead>`);
      parts.push('<tbody>');
      for (const row of rows) {
        parts.push(`<tr>${fields.map(f => `<td>${esc(row[f])}</td>`).join('')}</tr>`);
        a11y.push(`row: ${fields.map(f => `${f}=${row[f]}`).join(' ')}`);
      }
      parts.push('</tbody></table>');
      continue;
    }
    if (b.type === 'detail' && b.action) {
      const r = await callAction(engine, b.action, {}, ctx, vars);
      const row = r.body as Record<string, unknown>;
      parts.push('<dl>');
      for (const [k, v] of Object.entries(row ?? {})) { parts.push(`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`); a11y.push(`${k}: ${v}`); }
      parts.push('</dl>');
      continue;
    }
    if (b.type === 'form' && b.name) {
      let act: Node | null = null;
      if (b.action) { try { act = resolveRef(engine.app, screen.domain, b.action); } catch { act = null; } }
      const route = act?.kind === 'action' ? (act.spec as ActionSpec).route ?? '#' : '#';
      const method = act?.kind === 'action' ? ((act.spec as ActionSpec).method ?? 'POST') : 'POST';
      parts.push(`<form method="${esc(method.toLowerCase())}" action="${esc(route)}" data-form="${esc(b.name)}">`);
      a11y.push(`form ${b.name} -> ${method} ${route}`);
      for (const f of b.fields ?? []) {
        const fo = typeof f === 'string' ? { name: f } : f;
        const t = fo.type === 'bool' ? 'checkbox' : fo.type === 'int' || fo.type === 'float' ? 'number' : fo.type === 'text' ? 'textarea' : 'text';
        const req = fo.required ? ' required' : '';
        // browsers omit an unticked checkbox; the blank value before it says "no"
        if (t === 'checkbox') parts.push(`<input type="hidden" name="${esc(fo.name)}" value="">`);
        parts.push(`<label>${esc(fo.label ?? fo.name)}<input type="${t}" name="${esc(fo.name)}"${req}></label>`);
        a11y.push(`field ${fo.name}${fo.required ? ' (required)' : ''}`);
      }
      parts.push(`<button type="submit">${esc(b.submit ?? 'Submit')}</button></form>`);
      a11y.push(`submit ${b.submit ?? 'Submit'}`);
      continue;
    }
  }
  const title = spec.title ?? screen.name;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body><main data-screen="${esc(screen.gid)}"><h1>${esc(title)}</h1>${parts.join('\n')}</main></body></html>`;
  return { html, a11y: a11y.join('\n') };
}
