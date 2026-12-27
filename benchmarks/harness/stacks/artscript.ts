// ArtScript baseline adapter (whitepaper 6.1 baseline 2).
// Toolchain: `npm create artscript@latest` projects; `art` CLI via the
// @artscript/core package (npx -y @artscript/core, or ART_SCRIPT_BIN env
// pointing at a local `art` binary for offline runs).
// Pipeline: npm install -> art build (dist/ bundle) -> art check --ai ->
// node dist/server.js (SSR pages + REST + server fns + cookie auth).
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stopChild } from '../proc.ts';
import type { StackAdapter, PrepResult, BuildResult, VerifyResult, ServerHandle } from './types.ts';
import type { Task } from '../tasks.ts';

const ART_BIN = process.env.ART_SCRIPT_BIN; // e.g. "/path/to/art" or "npx art"

function artCmd(): { cmd: string; baseArgs: string[] } {
  if (ART_BIN) {
    const parts = ART_BIN.split(' ');
    return { cmd: parts[0], baseArgs: [...parts.slice(1)] };
  }
  // `npx art` resolves the local node_modules/.bin/art installed by npm install
  return { cmd: 'npx', baseArgs: ['--no-install', 'art'] };
}

function sh(args: string[], cwd: string, timeoutMs = 300_000): { code: number; out: string } {
  const { cmd, baseArgs } = artCmd();
  try {
    const out = execFileSync(cmd, [...baseArgs, ...args], { cwd, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}` };
  }
}

const CONVENTIONS = `Stack: ArtScript — a compact full-stack language for AI agents (artscript.dev).
- Scaffold: npm create artscript@latest . --yes  (or write package.json with "@artscript/core" dep and an "art" bin; scripts: dev/build/check = art dev/build/check)
- Language: .art files in src/ — model/api/auth/server fn/state/computed declarations + a tag-per-line view. Read the bundled spec first: npx art spec  (ARTSCRIPT.md ~3.4K tokens; ARTSCRIPT-EDIT.md for changing existing code).
- Check: npx art check --ai   (JSON errors; fix until clean)
- Context: npx art context <Name>
- Edits: prefer npx art patch over rewriting files.
- Build+serve: npm run build (art build -> dist/), then PORT=<port> node dist/server.js serves SSR HTML + the API. Data persists in ./data (SQLite) or ART_DATA_DIR.
- HTTP surface conventions (fixed by the framework):
  * model+api -> REST /api/<name>: GET list (bare JSON array), POST create (201 row), PATCH /api/<name>/:id (partial update, 200 row), DELETE /api/<name>/:id (204 empty). Query: ?where=/search=/sort=/limit=.
  * api access: plain = public; "login" needs a session; "private" scopes rows to the session user via an owner: ID field (auto-filled); "readonly" after private = clients read, server fns write; "admin" = anyone reads, admins write.
  * auth <api> (model needs email: Email + password: String) -> POST /api/_auth/signup {email,password,name} (201 + art_session cookie), POST /api/_auth/login {email,password} (200 + cookie), GET /api/_auth/me. Sessions are cookies; the suite manages them.
  * server fn name(args) -> POST /api/_fn/name with JSON body {"args":[...]} -> 200 result; inside: db.<api>.list/count/get/create/update/remove (unscoped), me (user or null), fail("msg", status?).
  * page Name "/route" -> server-rendered HTML at that route.
- Passwords must be >= 8 chars.`;

// Required .art declarations per task — the held-back suite binds logical
// ops to these names (acceptance/routes/artscript/<task>.json).
const SURFACES: Record<string, string> = {
  todo: `Required declarations:
- model User { id: ID, email: Email, password: String, name: String }
  api users: User
  auth users
- model Task { id: ID, title: String min=1, done: Bool = false, owner: ID }
  api tasks: Task private
- page Tasks "/tasks" — heading text "My tasks", lists the caller's tasks, form to create one (title, done)`,
  booking: `Required declarations:
- model User { id: ID, email: Email, password: String, name: String }
  api users: User
  auth users
- model Service { id: ID, name: String min=1, duration: Number = 30, price: Number = 0 }
  api services: Service
- model Booking { id: ID, service: Service, customer: String, date: String, slot: String, status: String = "confirmed", owner: ID }
  api bookings: Booking private
- server fn slots(date) -> rows [{slot, booked}] grouping that date's bookings by slot (count all bookings per slot)
- pages: Services "/services" (public list), Bookings "/bookings" (caller's bookings + status), Book "/book" (booking form)`,
  dashboard: `Required declarations:
- model Sale { id: ID, item: String min=1, qty: Number, amount: Number, region: String }
  api sales: Sale
- server fn totals() -> [{revenue, orders, units}] summed over all sales
- server fn byRegion(region?) -> [{region, revenue, orders}] grouped by region (optional region filter)
- server fn recent() -> up to 5 most recent sales rows
- page Home "/" — text "Sales dashboard" + totals/byRegion/recent rendered`,
  'crud-auth': `Required declarations:
- model Account { id: ID, email: Email, password: String, name: String, role: String }
  api accounts: Account
  auth accounts            // first signup becomes "admin" automatically, later ones "user"
- model Post { id: ID, title: String min=1, body: String, status: String = "published", owner: ID }
  api posts: Post private readonly
- server fn feed() -> all posts (public; db.posts.list() is unscoped inside server fns)
- server fn createPost(input) — requires me; sets owner=me, defaults status "published"; returns the row
- server fn updatePost(id, patch) — caller must own the post (or be admin); returns the row
- server fn deletePost(id) — admin role required; returns {deleted: 1}; fail("forbidden", 403) otherwise
- pages: Posts "/posts" (public feed with titles), New "/new" (create-post form)`,
};

export class ArtScriptAdapter implements StackAdapter {
  name = 'artscript';

  setupDoc(task?: Task): string {
    const surface = task ? SURFACES[task.id] : undefined;
    return `${CONVENTIONS}${surface ? `\n\n${surface}` : ''}`;
  }

  async prepare(workspace: string): Promise<PrepResult> {
    return { ok: true, notes: ['agent scaffolds via npm create artscript or art init'] };
  }

  async build(workspace: string): Promise<BuildResult> {
    const t0 = performance.now();
    if (!existsSync(join(workspace, 'package.json'))) return { ok: false, wallMs: 0, log: 'no package.json — agent did not scaffold' };
    try {
      execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: workspace, encoding: 'utf8', timeout: 600_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
      return { ok: false, wallMs: performance.now() - t0, log: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`.slice(-2000) };
    }
    // art build produces dist/ (app.js bundle + server.js) needed for SSR + prod serve
    const b = sh(['build'], workspace);
    return { ok: b.code === 0, wallMs: performance.now() - t0, log: b.out.slice(-2000) };
  }

  async verify(workspace: string): Promise<VerifyResult> {
    const notes: string[] = [];
    const t0 = performance.now();
    const r = sh(['check', '--ai'], workspace);
    const wallMs = performance.now() - t0;
    // --ai prints one JSON error per line; clean = no JSON error lines
    const errLines = r.out.split('\n').filter(l => { try { const j = JSON.parse(l); return j && (j.code || j.error || j.severity === 'error'); } catch { return false; } });
    const ok = r.code === 0 && errLines.length === 0;
    if (!ok) notes.push(`art check: ${r.out.slice(-400)}`);
    return { ok, wallMs, verifyWallMs: wallMs, tokens: null, notes };
  }

  async start(workspace: string, port: number): Promise<ServerHandle> {
    // Prefer the built server (SSR pages + API); fall back to `art dev`.
    const distServer = join(workspace, 'dist', 'server.js');
    if (existsSync(distServer)) {
      const child = spawn(process.execPath, [distServer], {
        cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
        env: { ...process.env, CI: '1', PORT: String(port), ART_DATA_DIR: join(workspace, 'data') },
      });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { out += d; });
      const ready = await waitReady(child, port, 30_000);
      if (ready.ok) return { ok: true, baseUrl: `http://127.0.0.1:${port}`, stop: () => stopChild(child), notes: [] };
      void stopChild(child);
      return { ok: false, notes: [`dist/server.js not ready: ${out.slice(-300)}`] };
    }
    const { cmd, baseArgs } = artCmd();
    const args = [...baseArgs, 'dev', '--port', String(port)];
    const child = spawn(cmd, args, { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, CI: '1' } });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (/listening|localhost|ready|started/i.test(out)) break;
      await new Promise(r => setTimeout(r, 300));
      if (child.exitCode !== null) { void stopChild(child); return { ok: false, notes: [`art dev exited ${child.exitCode}: ${out.slice(-300)}`] }; }
    }
    const probeDeadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < probeDeadline && !ready) {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/_health`, { signal: AbortSignal.timeout(2000) }); ready = r.status < 500; } catch { await new Promise(r => setTimeout(r, 300)); }
    }
    if (!ready) { void stopChild(child); return { ok: false, notes: [`art dev not ready on :${port}: ${out.slice(-300)}`] }; }
    return { ok: true, baseUrl: `http://127.0.0.1:${port}`, stop: () => stopChild(child), notes: [] };
  }
}

async function waitReady(child: ReturnType<typeof spawn>, port: number, ms: number): Promise<{ ok: boolean }> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return { ok: false };
    try {
      // /api/_health only answers once the server finished init (schema,
      // tables); the SPA shell can serve earlier and race first API calls
      const r = await fetch(`http://127.0.0.1:${port}/api/_health`, { signal: AbortSignal.timeout(2000) });
      if (r.status < 500) return { ok: true };
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  return { ok: false };
}
