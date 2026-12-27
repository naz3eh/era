// Next.js 16 + Drizzle baseline adapter (whitepaper 6.1 baseline 1).
// The agent scaffolds and implements the app; the deterministic pipeline
// is npm install -> next build -> next start. Baseline compliance
// (drizzle-orm + better-sqlite3 in dependencies) is checked in verify().
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stopChild } from '../proc.ts';
import type { StackAdapter, PrepResult, BuildResult, VerifyResult, ServerHandle } from './types.ts';
import type { Task } from '../tasks.ts';

function sh(cmd: string, args: string[], cwd: string, timeoutMs = 600_000): { code: number; out: string } {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', NEXT_TELEMETRY_DISABLED: '1' } });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}` };
  }
}

// Required API routes + pages per task — the held-back suite binds
// logical ops to exactly these paths (acceptance/routes/nextjs/<task>.json).
const SURFACES: Record<string, string> = {
  todo: `- API routes: app/api/signup/route.ts POST, app/api/login/route.ts POST,
  app/api/tasks/route.ts GET (list) + POST (create), app/api/tasks/update/route.ts POST,
  app/api/tasks/delete/route.ts POST
- page: app/tasks/page.tsx ("My tasks" + caller's tasks + create form)`,
  booking: `- API routes: app/api/signup/route.ts POST, app/api/services/route.ts GET+POST,
  app/api/bookings/route.ts GET+POST, app/api/bookings/cancel/route.ts POST,
  app/api/slots/route.ts GET (?date=)
- pages: app/services/page.tsx, app/bookings/page.tsx, app/book/page.tsx`,
  dashboard: `- API routes: app/api/sales/route.ts GET+POST, app/api/totals/route.ts GET,
  app/api/byRegion/route.ts GET (?region= optional), app/api/recent/route.ts GET
- page: app/page.tsx ("Sales dashboard" + totals/byRegion/recent)`,
  'crud-auth': `- API routes: app/api/signup/route.ts POST, app/api/login/route.ts POST,
  app/api/posts/route.ts GET (own posts) + POST (create), app/api/feed/route.ts GET (public feed),
  app/api/posts/update/route.ts POST, app/api/posts/delete/route.ts POST (admin only)
- pages: app/posts/page.tsx (public feed), app/new/page.tsx (create form)`,
};

export class NextJsAdapter implements StackAdapter {
  name = 'nextjs';

  setupDoc(task?: Task): string {
    const surface = task ? SURFACES[task.id] : undefined;
    return `# Next.js 16 + Drizzle baseline setup
Stack: Next.js 16 (App Router, TypeScript) + Drizzle ORM on SQLite (better-sqlite3). Zero-config is fine; you choose file layout.
Conventions:
- Scaffold with: npx --yes create-next-app@latest . --ts --app --eslint --src-dir --import-alias "@/*" --use-npm --yes
- Deps: npm i drizzle-orm better-sqlite3 && npm i -D @types/better-sqlite3 drizzle-kit
- DB: src/db/schema.ts (drizzle sqliteTable), src/db/index.ts (drizzle(better-sqlite3)). Migrations via drizzle-kit push or plain CREATE TABLE in a server-only module — your choice, but data must persist across requests in one server process.
- API routes: src/app/api/<path>/route.ts exporting GET/POST handlers returning Response.json(...). Parse JSON bodies with await req.json().
- Auth: read the "X-User-Email" header (req.headers.get('x-user-email')) and resolve it to your users table row; owner-scoped lists filter by that user id; missing/unknown user on owner-scoped endpoints -> 403.
- Pages: src/app/<path>/page.tsx server components rendering HTML (forms with method="post" action="/api/..." are fine; client components allowed).
- List endpoints return { rows: [...], count: n }. Create returns the row (201). Update returns row (200). Delete returns { deleted: n }.
- Login: verify email+password against stored users; 401 on mismatch.
After implementing run: npm install && npm run build && npm start -- -p <port>. Fix all type/build errors.${surface ? `\n\nRequired surface for this app:\n${surface}` : ''}`;
  }

  async prepare(_workspace: string, _task: Task): Promise<PrepResult> {
    return { ok: true, notes: ['agent scaffolds the project itself'] };
  }

  async build(workspace: string): Promise<BuildResult> {
    const t0 = performance.now();
    if (!existsSync(join(workspace, 'package.json'))) return { ok: false, wallMs: 0, log: 'no package.json — agent did not scaffold' };
    const r = sh('npm', ['install', '--no-audit', '--no-fund'], workspace);
    return { ok: r.code === 0, wallMs: performance.now() - t0, log: r.out.slice(-2000) };
  }

  async verify(workspace: string): Promise<VerifyResult> {
    const notes: string[] = [];
    const pkgPath = join(workspace, 'package.json');
    if (!existsSync(pkgPath)) return { ok: false, wallMs: 0, tokens: null, notes: ['no package.json'] };
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    for (const d of ['drizzle-orm', 'better-sqlite3'])
      if (!deps[d]) notes.push(`baseline violation: ${d} not in package.json dependencies`);
    const t0 = performance.now();
    const r = sh('npm', ['run', 'build'], workspace);
    const wallMs = performance.now() - t0;
    const ok = r.code === 0 && notes.length === 0;
    if (r.code !== 0) notes.push(`next build failed: ${r.out.slice(-400)}`);
    return { ok, wallMs, verifyWallMs: wallMs, tokens: null, notes };
  }

  async start(workspace: string, port: number): Promise<ServerHandle> {
    const child = spawn('npx', ['next', 'start', '-p', String(port), '-H', '127.0.0.1'], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, CI: '1', NEXT_TELEMETRY_DISABLED: '1' } });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (/Ready in|started server|Local:\s*http/.test(out)) break;
      await new Promise(r => setTimeout(r, 200));
      if (child.exitCode !== null) { void stopChild(child); return { ok: false, notes: [`next start exited ${child.exitCode}: ${out.slice(-300)}`] }; }
    }
    // probe readiness
    const probeDeadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < probeDeadline && !ready) {
      try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }); ready = r.status < 500; } catch { await new Promise(r => setTimeout(r, 300)); }
    }
    if (!ready) { void stopChild(child); return { ok: false, notes: [`server not ready: ${out.slice(-300)}`] }; }
    return { ok: true, baseUrl: `http://127.0.0.1:${port}`, stop: () => stopChild(child), notes: [] };
  }
}
