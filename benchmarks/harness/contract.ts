// Held-back acceptance contract: stack-neutral behavioral steps run
// against any implementation (era serve, next start, art dist server).
// Agents never see these files; they encode the external behavior the
// task prompt requires.
//
// Steps (acceptance/<task>.json) name logical OPERATIONS, not URLs:
//   { "do":"call", "op":"task.create", "args":{...}, "as":"a@x.com",
//     "capture":{"t1":"id"}, "expect":{...} }
//   { "do":"expect", "expect":{...} }   // re-assert last response
//
// Each stack binds ops to concrete HTTP in acceptance/routes/<stack>/
// <task>.json: method, path (with $arg templates), optional body
// template, response normalization, and how `as` maps to auth
// (header identity vs cookie session). Assertions are identical across
// stacks; only transport binding differs.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Step, Expect } from './tasks.ts';

export interface StepResult { i: number; ok: boolean; ms: number; error?: string; detail?: string }
export interface AcceptanceResult { pass: boolean; steps: StepResult[]; wallMs: number }

const HERE = dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 15_000;

interface RouteOp {
  method: string;
  path: string;
  query?: Record<string, unknown>; // template params; unresolved $refs are omitted
  body?: unknown;               // template; false = no body; omitted = args object
  emptyTo?: unknown;            // substitute when response body is empty
}
interface RouteMap {
  auth?: { type: 'header'; name: string } | { type: 'session'; cookie: string };
  normalize?: 'arrayToRows';
  ops: Record<string, RouteOp>;
}

export function loadRouteMap(stack: string, taskId: string): RouteMap {
  const p = join(HERE, 'acceptance', 'routes', stack, `${taskId}.json`);
  return JSON.parse(readFileSync(p, 'utf8')) as RouteMap;
}

// ---------- template resolution ----------
// "$name" / "$name.dotted" -> scope lookup; "$name|fallback" -> lookup ?? fallback.
// Unresolved full-match refs return { missing: true } so callers can omit
// optional object keys or trailing array elements.
function lookup(scope: Record<string, unknown>, path: string): { v: unknown; ok: boolean } {
  let cur: unknown = scope[path.split('.')[0]];
  for (const seg of path.split('.').slice(1)) {
    if (cur === null || cur === undefined) return { v: undefined, ok: false };
    cur = (cur as Record<string, unknown>)[seg];
  }
  return { v: cur, ok: cur !== undefined };
}

function resolveTemplate(v: unknown, scope: Record<string, unknown>): { v: unknown; missing: boolean } {
  if (typeof v === 'string') {
    const m = v.match(/^\$([\w.]+)(?:\|(.*))?$/s);
    if (m) {
      const r = lookup(scope, m[1]);
      if (r.ok) return { v: r.v, missing: false };
      if (m[2] !== undefined) return { v: resolveTemplate(m[2], scope).v, missing: false };
      return { v: undefined, missing: true };
    }
    // embedded refs inside a longer string
    let missing = false;
    const out = v.replace(/\$([\w.]+)(?:\|([^|]*))?/g, (_, name, fb) => {
      const r = lookup(scope, name);
      if (r.ok) return String(r.v);
      if (fb !== undefined) return fb;
      missing = true;
      return `$${name}`;
    });
    return { v: out, missing };
  }
  if (Array.isArray(v)) {
    const arr = v.map(x => resolveTemplate(x, scope));
    // drop trailing elements that resolved to nothing (optional trailing
    // args); a partially-resolved object still counts as present
    while (arr.length && arr[arr.length - 1].missing && arr[arr.length - 1].v === undefined) arr.pop();
    return { v: arr.map(x => x.v), missing: arr.some(x => x.missing && x.v === undefined) };
  }
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const r = resolveTemplate(x, scope);
      if (r.missing) continue; // omit keys whose $ref is unresolved
      o[k] = r.v;
    }
    // an object is "present" even when some keys were omitted
    return { v: o, missing: false };
  }
  return { v, missing: false };
}

// ---------- response matching ----------
function looseEq(a: unknown, b: unknown): boolean {
  if (typeof b === 'number' && typeof a === 'number') return Math.abs(a - b) < 0.001;
  if (typeof b === 'boolean') return a === b || a === (b ? 1 : 0) || a === String(b) || a === (b ? 'true' : 'false');
  if (typeof a === 'number' && typeof b === 'string' && b !== '' && !isNaN(Number(b))) return Math.abs(a - Number(b)) < 0.001;
  if (typeof a === 'string' && typeof b === 'number' && a !== '' && !isNaN(Number(a))) return Math.abs(Number(a) - b) < 0.001;
  return a === b;
}

// Deep subset match: expected object's keys must all match; each expected
// array element must subset-match at least one actual element (unordered).
export function subsetMatch(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== 'object') return looseEq(actual, expected);
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    return expected.every(e => actual.some(a => subsetMatch(a, e)));
  }
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) return false;
  return Object.entries(expected as Record<string, unknown>).every(([k, v]) =>
    subsetMatch((actual as Record<string, unknown>)[k], v));
}

function bodyCount(body: unknown): number | undefined {
  if (Array.isArray(body)) return body.length;
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b.count === 'number') return b.count;
    if (Array.isArray(b.rows)) return b.rows.length;
  }
  return undefined;
}

export function checkExpect(body: unknown, text: string, status: number, exp: Expect): string | null {
  if (exp.status !== undefined) {
    const ok = Array.isArray(exp.status) ? exp.status.includes(status) : status === exp.status;
    if (!ok) return `status ${status} not in ${JSON.stringify(exp.status)}`;
  }
  if (exp.jsonHas !== undefined && !subsetMatch(body, exp.jsonHas))
    return `jsonHas failed: ${JSON.stringify(exp.jsonHas)} not subset of ${JSON.stringify(body)?.slice(0, 300)}`;
  if (exp.count !== undefined) {
    const c = bodyCount(body);
    if (c !== exp.count) return `count ${c ?? 'n/a'} != ${exp.count}`;
  }
  if (exp.contains !== undefined && !text.includes(exp.contains))
    return `body missing "${exp.contains}"`;
  if (exp.notContains !== undefined && text.includes(exp.notContains))
    return `body unexpectedly contains "${exp.notContains}"`;
  return null;
}

// ---------- runner ----------
export async function runAcceptance(baseUrl: string, steps: Step[], routes: RouteMap): Promise<AcceptanceResult> {
  const vars: Record<string, unknown> = {};
  const sessions = new Map<string, string>(); // identity -> "name=value" cookie pair
  let lastBody: unknown = null, lastText = '', lastStatus = 0;
  const results: StepResult[] = [];
  const t0 = performance.now();

  const identityOf = (s: Extract<Step, { do: 'call' }>): string | undefined => {
    if (s.as !== undefined) return String(s.as);
    const e = s.args?.email;
    return typeof e === 'string' ? e : undefined;
  };

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const t = performance.now();
    try {
      if (s.do === 'call') {
        const op = routes.ops[s.op];
        if (!op) {
          results.push({ i, ok: false, ms: 0, error: `no route binding for op "${s.op}" in ${routes ? 'route map' : ''}` });
          continue;
        }
        // resolve $refs inside args against captured vars first, so
        // downstream templates see concrete values (e.g. args.id="$p2")
        const resolvedArgs = s.args ? resolveTemplate(s.args, vars).v as Record<string, unknown> : {};
        const scope = { ...vars, ...resolvedArgs };
        let path = String(resolveTemplate(op.path, scope).v);
        if (op.query) {
          const qs = new URLSearchParams();
          for (const [k, v] of Object.entries(op.query)) {
            const r = resolveTemplate(v, scope);
            if (!r.missing && r.v !== undefined) qs.set(k, String(r.v));
          }
          const q = qs.toString();
          if (q) path += (path.includes('?') ? '&' : '?') + q;
        }
        const headers: Record<string, string> = {};
        const ident = identityOf(s);
        if (ident !== undefined && routes.auth?.type === 'header') headers[routes.auth.name] = ident;
        if (ident !== undefined && routes.auth?.type === 'session') {
          const ck = sessions.get(ident);
          if (ck) headers.cookie = ck;
        }
        let body: string | undefined;
        const method = op.method.toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && op.body !== false) {
          const tmpl = op.body !== undefined ? op.body : resolvedArgs;
          const payload = resolveTemplate(tmpl, scope).v;
          if (payload !== undefined) {
            headers['content-type'] = 'application/json';
            body = JSON.stringify(payload);
          }
        }
        const res = await fetch(`${baseUrl}${path}`, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
        lastStatus = res.status;
        lastText = await res.text();
        // capture session cookie(s) for this identity
        const setCookies = res.headers.getSetCookie?.() ?? [];
        if (routes.auth?.type === 'session' && setCookies.length) {
          const want = routes.auth.cookie;
          for (const sc of setCookies) {
            const pair = sc.split(';')[0];
            if (pair.startsWith(`${want}=`) && ident) sessions.set(ident, pair);
          }
        }
        try { lastBody = JSON.parse(lastText); } catch { lastBody = null; }
        if (routes.normalize === 'arrayToRows' && Array.isArray(lastBody))
          lastBody = { rows: lastBody, count: lastBody.length };
        if (op.emptyTo !== undefined && (lastBody === null || lastBody === undefined)) lastBody = op.emptyTo;
        vars.last = lastBody;
        if (s.capture && lastBody && typeof lastBody === 'object') {
          for (const [name, p] of Object.entries(s.capture)) {
            let cur: unknown = lastBody;
            for (const seg of p.split('.')) cur = (cur as Record<string, unknown> | null)?.[seg];
            if (cur !== undefined) vars[name] = cur;
          }
        }
        if (s.expect) {
          const err = checkExpect(lastBody, lastText, lastStatus, s.expect);
          results.push({ i, ok: !err, ms: performance.now() - t, error: err ?? undefined, detail: `${method} ${path} -> ${lastStatus}` });
        } else {
          results.push({ i, ok: true, ms: performance.now() - t, detail: `${method} ${path} -> ${lastStatus}` });
        }
      } else {
        // expect step: re-assert against last response
        if (!s.expect) { results.push({ i, ok: false, ms: 0, error: 'expect step needs expect' }); continue; }
        const err = checkExpect(lastBody, lastText, lastStatus, s.expect);
        results.push({ i, ok: !err, ms: performance.now() - t, error: err ?? undefined });
      }
    } catch (e) {
      results.push({ i, ok: false, ms: performance.now() - t, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { pass: results.every(r => r.ok), steps: results, wallMs: performance.now() - t0 };
}
