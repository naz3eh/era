// Runs the code blocks in the docs. Each page gets its own copy of the
// examples and runs top to bottom, like a reader would.
//   ```sh              run it; it must exit 0
//   ```sh exit=1       it must exit 1
//   ```sh serve        start it and keep it running until the page ends
//   ```sh network      needs the npm registry; runs only with ERA_DOCS_NETWORK=1
//   ```text output     must match what the block before it printed
//   ```era title="f"   saved as f (also ts and json)
//   ```era             must apply to an empty app, check clean and verify;
//                      `part` only has to parse, `bad` is meant to fail
//   ```text, ```json   shown only (json must still parse)
// In output, a line with only ... matches any lines, and times are ignored.
//   node scripts/docs/examples.ts --update [page]   rewrite output blocks
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applySource, parseSlice } from '../../packages/era/src/ops.ts';
import { verifyApp } from '../../packages/era/src/verify.ts';
import { codeBlocks, type Block } from './markdown.ts';
import { PAGES } from './pages.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fileOf = (path: string) => join(REPO, path === 'AGENTS' ? 'AGENTS.md' : `docs/${path}.md`);
export interface PageRun { ran: number; skipped: string[]; outputs: Map<number, string> }

// Below the range the system hands out, so a curl elsewhere cannot take the
// port between this check and the server starting.
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    const free = await new Promise<boolean>(r => { const s = createServer().once('error', () => r(false)).listen(port, '127.0.0.1', () => s.close(() => r(true))); });
    if (free) return port;
  }
}

async function listening(port: number, child: ChildProcess): Promise<void> {
  let log = '';
  for (const s of [child.stdout, child.stderr]) s?.on('data', d => { log += d; });
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}\n${log}`);
    if (await new Promise<boolean>(r => { const c = connect(port, '127.0.0.1', () => { c.destroy(); r(true); }).on('error', () => r(false)); })) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`nothing listening on ${port} after 30s\n${log}`);
}

// Not execFileSync: that would stop every other page while this one waits.
function sh(script: string, cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((res, rej) => {
    const child = spawn('bash', ['-c', script], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 600_000 });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.once('error', rej).once('close', code => res({ code, out }));
  });
}

const times = (s: string) => s.replace(/\d+(?:\.\d+)?ms/g, '0.0ms').replace(/\b(agent|acc)=[\d.]+s/g, '$1=0.0s');
const tidy = (s: string) => times(s).split('\n').map(l => l.trimEnd()).join('\n').trim();

export function outputMatches(want: string, got: string): boolean {
  const re = tidy(want).split('\n').map(l => l === '...' ? '(?:.*\\n)*?' : l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n').join('');
  return new RegExp(`^${re}$`).test(tidy(got) + '\n');
}

async function applyAlone(src: string): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'era-docs-'));
  try {
    const { errors } = applySource(root, src);
    if (errors.length) throw new Error(errors.map(e => `${e.code}: ${e.message}`).join('\n'));
    const v = await verifyApp(root);
    if (v.failed) throw new Error(JSON.stringify(v.receipts.filter(r => !r.pass)));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function runPage(path: string, opts: { update?: boolean } = {}): Promise<PageRun> {
  const blocks = codeBlocks(readFileSync(fileOf(path), 'utf8'));
  const run: PageRun = { ran: 0, skipped: [], outputs: new Map() };
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'era-docs-')));
  const clone = join(box, 'clone'), shims = join(box, 'bin'), start = path === 'getting-started' ? box : clone;
  const servers: ChildProcess[] = [];
  const ports = [await freePort(), await freePort()];
  // pages run in parallel, so each gets its own ports
  const local = (s: string) => s.replaceAll('3000', String(ports[0])).replaceAll('5100', String(ports[1]));
  const clean = (s: string) => s.replaceAll(String(ports[0]), '3000').replaceAll(String(ports[1]), '5100').replaceAll(clone, '/path/to/era').replaceAll(box, '/path/to');
  try {
    for (const d of ['packages', 'examples', 'benchmarks']) cpSync(join(REPO, d), join(clone, d), { recursive: true, filter: s => !/\/(node_modules|\.era|\.next)(\/|$)/.test(s) });
    mkdirSync(shims);
    // `git clone` copies this working tree instead of going to the network
    writeFileSync(join(shims, 'git'), `#!/bin/sh\n[ "$*" = "clone https://github.com/naz3eh/era.git" ] && cp -R "${clone}" era\n`);
    // other pages start with era installed
    if (start === clone) writeFileSync(join(shims, 'era'), `#!/bin/sh\nexec "${process.execPath}" "${clone}/packages/era/src/cli.ts" "$@"\n`);
    for (const f of ['git', 'era']) if (existsSync(join(shims, f))) chmodSync(join(shims, f), 0o755);
    const prefix = join(box, 'npm');
    const env = {
      ...process.env, NODE_NO_WARNINGS: '1', NODE_TEST_CONTEXT: undefined,
      npm_config_prefix: prefix, npm_config_offline: process.env.ERA_DOCS_NETWORK ? undefined : 'true', npm_config_update_notifier: 'false',
      PATH: [shims, join(prefix, 'bin'), dirname(process.execPath), process.env.PATH].join(delimiter),
    } as NodeJS.ProcessEnv;
    let cwd = start, last = '';

    const fail = (b: Block, why: string): never => { throw new Error(`docs/${path}.md:${b.line}: ${why}\n${b.code}`); };
    for (const b of blocks) {
      const has = (f: string) => b.flags.includes(f);
      if (b.lang === 'sh') {
        if (has('network') && !process.env.ERA_DOCS_NETWORK) { run.skipped.push(b.code); continue; }
        run.ran++;
        if (has('serve')) {
          const child = spawn('bash', ['-c', `exec ${local(b.code)}`], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
          servers.push(child);
          await listening(ports[0], child).catch(e => fail(b, (e as Error).message));
          continue;
        }
        const cwdFile = join(box, 'cwd');
        const script = `exec 2>&1\nset -eo pipefail\ntrap 'pwd > "${cwdFile}"' EXIT\n${local(b.code)}\n`;
        const { code, out } = await sh(script, cwd, env);
        last = clean(out);
        if (code !== (has('exit=1') ? 1 : 0)) fail(b, `exited ${code}\n${last}`);
        cwd = readFileSync(cwdFile, 'utf8').trim();
      } else if (has('output')) {
        run.outputs.set(b.line, last);
        if (!opts.update && !outputMatches(b.code, last)) fail(b, `output differs. Got:\n${last}\nDocs say:`);
      } else if (b.title) {
        run.ran++;
        mkdirSync(dirname(join(cwd, b.title)), { recursive: true });
        writeFileSync(join(cwd, b.title), b.code + '\n');
      } else if (has('bad')) {
        // error reference examples: generate.ts ran each one and recorded its error
      } else if (b.lang === 'era') {
        run.ran++;
        try {
          parseSlice(b.code);
          if (!has('part')) await applyAlone(b.code);
        } catch (e) { fail(b, (e as Error).message); }
      } else if (b.lang === 'json') {
        run.ran++;
        try { JSON.parse(b.code); } catch (e) { fail(b, (e as Error).message); }
      } else if (b.lang !== 'text') fail(b, `unknown block type "${b.info}"`);
    }
    return run;
  } finally {
    await Promise.all(servers.map(s => new Promise<void>(r => { if (s.exitCode !== null) return r(); s.once('exit', () => r()); s.kill(); })));
    rmSync(box, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), update = args.includes('--update');
  const only = args.filter(a => !a.startsWith('--'));
  for (const p of PAGES.filter(p => !only.length || only.includes(p.path))) {
    const r = await runPage(p.path, { update });
    console.log(`${p.path}: ${r.ran} blocks ran${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`);
    if (!update || !r.outputs.size) continue;
    const file = fileOf(p.path);
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const [line, got] of [...r.outputs].reverse()) {
      const end = lines.indexOf('```', line);
      const old = lines.slice(line, end).join('\n');
      if (!outputMatches(old, got) && !old.includes('...\n')) lines.splice(line, end - line, ...got.trimEnd().split('\n'));
    }
    writeFileSync(file, lines.join('\n'));
  }
}
