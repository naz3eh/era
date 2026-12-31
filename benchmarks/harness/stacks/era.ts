// Era stack adapter: the agent authors app.era (+ handlers/*.ts); the
// deterministic pipeline is `era apply` (compile slice ops -> sharded
// graph), `era check` + `era verify` (proof receipts), `era serve`
// (SSR + JSON + MCP). All real, zero-dependency, measured locally.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, cpSync, readdirSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isApplied } from '../../../packages/era/src/sources.ts';
import { stopChild } from '../proc.ts';
import type { StackAdapter, PrepResult, BuildResult, VerifyResult, ServerHandle } from './types.ts';
import type { Task } from '../tasks.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLI = join(REPO, 'packages', 'era', 'src', 'cli.ts');
const NODE = process.execPath;

function era(args: string[], cwd: string, timeoutMs = 120_000): { code: number; out: string } {
  try {
    const out = execFileSync(NODE, ['--experimental-strip-types', CLI, ...args, '--root', cwd], {
      cwd, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    // err.message repeats the command and stderr; appending it pushed the
    // receipts out of the truncated notes, so use it only when output is empty
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` || (err.message ?? '') };
  }
}

function hasNodes(workspace: string): boolean {
  const dir = join(workspace, 'domains');
  return existsSync(dir) && readdirSync(dir, { recursive: true }).some(f => {
    const p = String(f);
    return p.endsWith('.json') && !p.endsWith('domain.json');
  });
}

// Required action/screen routes per task — the held-back suite binds
// logical ops to exactly these paths (acceptance/routes/era/<task>.json).
const SURFACES: Record<string, string> = {
  todo: `- actions: signup route=/api/signup method=POST ; login route=/api/login method=POST
- tasks domain actions: list route=/api/tasks method=GET ; create route=/api/tasks method=POST
  update route=/api/tasks/update method=POST ; delete route=/api/tasks/delete method=POST
- screen @/tasks containing "My tasks" + a create form (title, done)`,
  booking: `- actions: signup route=/api/signup method=POST ; login route=/api/login method=POST
- catalog: services list route=/api/services method=GET ; create route=/api/services method=POST
- booking: bookings list route=/api/bookings method=GET ; create route=/api/bookings method=POST
  cancel route=/api/bookings/cancel method=POST ; slots compute route=/api/slots method=GET
- screens: @/services (public list) @/bookings (caller bookings + status) @/book (booking form)`,
  dashboard: `- sales: list route=/api/sales method=GET ; create route=/api/sales method=POST
- analytics compute actions: totals route=/api/totals method=GET ;
  byRegion route=/api/byRegion method=GET ; recent route=/api/recent method=GET
- screen @/ containing "Sales dashboard" + totals/byRegion/recent`,
  'crud-auth': `- actions: signup route=/api/signup method=POST ; login route=/api/login method=POST
- posts: create route=/api/posts method=POST ; list route=/api/posts method=GET
  feed route=/api/feed method=GET ; update route=/api/posts/update method=POST
  delete route=/api/posts/delete method=POST (admin role required)
- screens: @/posts (public feed) @/new (create form)`,
};

export class EraAdapter implements StackAdapter {
  name = 'era';
  private toolDir: string | null = null;

  // The agent gets a standalone `era` on PATH: a copy of packages/era in a
  // temp dir outside the repo plus a shell wrapper. Nothing the agent sees
  // (prompt, `which era`, the wrapper itself) reveals the repo path, so it
  // cannot wander into benchmarks/harness/{reference,acceptance}.
  agentPathDirs(): string[] {
    if (this.toolDir) return [join(this.toolDir, 'bin')];
    const dir = mkdtempSync(join(tmpdir(), 'era-agent-'));
    const pkgDir = join(dir, 'era');
    cpSync(join(REPO, 'packages', 'era'), pkgDir, {
      recursive: true,
      filter: (src) => !src.includes('node_modules') && !src.includes(`${join('packages', 'era')}/.era`),
    });
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'era'),
      `#!/bin/sh\nexec "${NODE}" --experimental-strip-types "${pkgDir}/src/cli.ts" "$@"\n`,
      { mode: 0o755 });
    this.toolDir = dir;
    return [binDir];
  }

  dispose(): void {
    if (this.toolDir) { rmSync(this.toolDir, { recursive: true, force: true }); this.toolDir = null; }
  }

  setupDoc(task?: Task): string {
    const surface = task ? SURFACES[task.id] : undefined;
    return `# Era stack setup
You are building an Era app. Era is an agent-first language: the whole app is a sharded domain graph.
Write ONE file app.era in the workspace root using the slice-op grammar below, plus optional pure-TS handlers under handlers/.

Slice grammar (one correct form per construct):
  domain <name> [exports=a,b] [imports=c,d] [purpose="..."]   switch current domain
  entity <name> <field>:<type>[!][=default] ... [ | <who> ]
  action <name> [op=<crud>] [entity=<eid>] [route=<r>] [method=GET|POST]
               [handler=<hid>] [compute=<json>] [policy=<who>]
  screen <name> @<route> [+ text "..."] [+ list <aid> [fields a,b]]
               [+ form <name> action=<aid> [fields f:t!,...]] [+ detail <aid>]
  policy <name> on <target> who=<who> ops=<csv> [fields=<csv>]
  accept <name>: <step> ; <step> ...   (verification criteria; steps may span multiple lines)
  handler <name> file=<path> [entry=<fn>] [inputs=<json>] [effects=<csv>]
  delete <kind> <name>

Field types: str int float bool date text, or <entityName> for refs. who: any|auth|owner|role:<r>.
Policy precedence: inline policy= (or a policy node targeting the action) is COMPLETE for that action — entity policies don't apply to it; without one, entity policies are the default. entity | who sugar grants that who ALL ops including delete — for per-op rules write explicit policy nodes instead, e.g. policy post_rw on post who=owner ops=read,create,update,list plus policy post_admin on post who=role:admin ops=delete. For owner-scoped list filtering rely on the entity's owner policy alone (no inline policy=).
Crud ops: list get create update delete. Action refs are domain-qualified: domain.name (e.g. tasks.list).
Compute actions (declarative analytics, no handler): compute={"source":"<entity or action name>","filter":{"f":"v"},"groupBy":"<field>","aggregate":[{"fn":"count|sum|avg|min|max","field":"<f>","as":"<name>"}],"limit":N} — reads source rows, equality-filters (HTTP query params merge in as extra equality filters automatically, e.g. ?date=...), groups, aggregates, limits. Use compute for totals/grouped counts/recent-lists instead of writing a handler.
Response envelopes: op=list and compute actions return {"rows":[...],"count":n}; op=get/create/update return the row object; op=delete returns {"deleted":1}.
Accept steps: call <aid> [k=v] [as <name>] ; => <aid> has k=v ; => <aid> count N ; => <aid> empty ;
  => view <route> contains "x" | form <name> fields a,b | link <href> ; => status <code> ; user <email|$var> ; view <route> contains "x"
Handlers: export async function handle(input, ctx) — ctx.input/ctx.user/ctx.now/ctx.app/ctx.callAction/ctx.fail/ctx.db; declare effects=db.read,db.write,http,clock.
ctx.db is raw SQL only — ctx.db.get(sql, params?)/ctx.db.all(sql, params?)/ctx.db.run(sql, params?); tables are named <domain>_<entity> with field names as columns (e.g. ctx.db.get('SELECT id,email FROM users_user WHERE email = ?', [email])). No ORM/query-builder methods exist.
Handler returns: any plain value -> 200 JSON body; return {status:<code>, body:<json>} for full control — 201 when creating a resource, 400 bad input, 401 bad credentials, 403 forbidden, 404 missing; ctx.fail(status, error, message) is shorthand for {status, body:{error,message}}; an uncaught throw -> 500.
Rules: no comment/prose fields anywhere; each action uses exactly ONE mode — op=, handler=, or compute= (never combine); names unique per domain across kinds — if action "login" exists, name its handler "loginImpl" and set handler=loginImpl (a handler also named "login" collides: E_DUP_NAME); imports= takes DOMAIN names (not entity names); cross-domain refs need the target exported AND the domain in imports=.

After writing app.era run:  era apply app.era
then:                      era check
then:                      era fix --apply   (auto-repairs E_NOT_EXPORTED/E_NOT_IMPORTED/E_FIELD_TYPE with zero edits)
then:                      era check ; era verify
(the era CLI is on PATH; the app root defaults to the current directory)
Fix every remaining reported error until check is clean and all accept receipts pass.
Caller identity for HTTP calls: the "x-user-email" header (or ?as=<email>) resolves to the user entity row; owner-scoped actions require it (403 without). Custom auth handlers should return 401 for bad credentials and 400 for missing fields.${surface ? `\n\nRequired HTTP surface for this app:\n${surface}` : ''}`;
  }

  async prepare(workspace: string): Promise<PrepResult> {
    mkdirSync(join(workspace, 'handlers'), { recursive: true });
    return { ok: true, notes: [] };
  }

  async build(workspace: string): Promise<BuildResult> {
    const t0 = performance.now();
    if (!existsSync(join(workspace, 'app.era'))) return { ok: false, wallMs: 0, log: 'no app.era written' };
    const done = (r: { code: number; out: string }): BuildResult => ({ ok: r.code === 0, wallMs: performance.now() - t0, log: r.out.slice(-2000) });
    // The agent has normally applied app.era and may have repaired the graph
    // since. Never replace a graph that checks clean with one that doesn't.
    if (!hasNodes(workspace)) return done(era(['apply', 'app.era'], workspace));
    const before = era(['check'], workspace);
    if (isApplied(workspace, 'app.era')) return done(before);
    const saved = mkdtempSync(join(tmpdir(), 'era-build-'));
    try {
      const state = ['domains', '.era'].filter(d => existsSync(join(workspace, d)));
      for (const d of state) cpSync(join(workspace, d), join(saved, d), { recursive: true });
      const applied = era(['apply', 'app.era'], workspace);
      if (applied.code === 0 || before.code !== 0) return done(applied);
      for (const d of ['domains', '.era']) rmSync(join(workspace, d), { recursive: true, force: true });
      for (const d of state) cpSync(join(saved, d), join(workspace, d), { recursive: true });
      return done({ code: 0, out: `${before.out}kept the agent's graph; its app.era is stale: ${applied.out}` });
    } finally { rmSync(saved, { recursive: true, force: true }); }
  }

  async verify(workspace: string): Promise<VerifyResult> {
    const t0 = performance.now();
    const notes: string[] = [];
    const chk = era(['check'], workspace);
    const checkOk = chk.code === 0 && /ok\s+\d+ node/.test(chk.out);
    if (!checkOk) notes.push(`check failed: ${chk.out.slice(-1000)}`);
    const t1 = performance.now();
    const ver = era(['verify'], workspace);
    const verifyWallMs = performance.now() - t1;
    const m = ver.out.match(/(\d+)\/(\d+) receipts pass/);
    const pass = !!m && m[1] === m[2] && ver.code === 0 && !/FAIL/.test(ver.out);
    if (!pass) notes.push(`verify: ${ver.out.slice(-1000)}`);
    return { ok: checkOk && pass, wallMs: performance.now() - t0, verifyWallMs, tokens: null, notes };
  }

  async start(workspace: string, port: number): Promise<ServerHandle> {
    const child = spawn(NODE, ['--experimental-strip-types', CLI, 'serve', '--root', workspace, '--port', String(port)], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    // wait for listen
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (out.includes(`localhost:${port}`) || out.includes('listening')) break;
      await new Promise(r => setTimeout(r, 100));
      if (child.exitCode !== null) { void stopChild(child); return { ok: false, notes: [`serve exited ${child.exitCode}: ${out.slice(-300)}`] }; }
    }
    return {
      ok: true, baseUrl: `http://127.0.0.1:${port}`,
      stop: () => stopChild(child),
      notes: [],
    };
  }
}
