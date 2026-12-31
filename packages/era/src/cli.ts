#!/usr/bin/env node
// era — agent-first language CLI (v0.1 MVP). Zero runtime dependencies;
// requires Node 22.18+ (type stripping enabled by default) or Node 22.6+
// with --experimental-strip-types.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadApp, initApp, readRevisions, GraphError } from './graph/store.ts';
import { l0, l1, l2 } from './graph/manifest.ts';
import { applySource } from './ops.ts';
import { checkApp, packet } from './check/checker.ts';
import { impact } from './check/impact.ts';
import { fixApply } from './check/repair.ts';
import { verifyApp } from './verify.ts';
import { summarize } from './stats.ts';
import { record } from './stats.ts';
import { runLoop, loopList } from './loop.ts';
import { openEngine } from './runtime/engine.ts';
import { serveApp } from './runtime/server.ts';
import { handleMcp } from './mcp.ts';
import { countTokens } from './tokens.ts';

interface Args { _: string[]; [k: string]: string | boolean | undefined }

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[k] = next; i++; }
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

function findRoot(flag: string | undefined): string {
  return resolve(flag ?? process.cwd());
}

function out(text: string): void { process.stdout.write(text + '\n'); }
function jout(v: unknown): void { out(JSON.stringify(v, null, 2)); }

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const root = findRoot(args.root as string | undefined);

  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
      out(`era — agent-first language CLI

  era init [dir]                      scaffold an app
  era map [--root D]                  L0 root map (~200-400 tokens)
  era domain <name>                   L1 domain manifest
  era context <target> [--budget N] [--since REV]
  era apply <file|-> [--format slice|jsonpatch] [--domain D] [--no-check]
  era check [--since REV] [--packets]
  era impact <ref> [ref...]
  era fix [--apply]
  era verify [--since REV] [--json]
  era stats [--json]
  era build [--out dist]
  era serve [--port N] [--host H]
  era mcp                            stdio MCP server (graph + action tools)
  era loop list | run [--domain D] [--budget N] [--turns N] [--agent-cmd CMD] [--dry-run]
  era tokens <text|@file>

conventions:
  node names are unique per domain across kinds — if an action "login"
  exists, name its handler "loginImpl" (handler=loginImpl), never "login"
  each action has exactly one mode: op=, handler=, or compute=
  compute={"source":"<ent|action>","filter":{"f":"v"},"groupBy":"<f>",
    "aggregate":[{"fn":"count|sum|avg|min|max","field":"<f>","as":"<n>"}],
    "limit":N} — declarative analytics; query params auto-filter
  envelopes: list/compute -> {"rows":[...],"count":n}; get/create/update
    -> row; delete -> {"deleted":1}
  handlers: ctx.db.get/all/run(sql, params?) is raw SQL over tables
  named <domain>_<entity>; return {status:<http>, body:<json>} —
  201 for creates, 400/401/403/404 for typed errors; ctx.fail(status,
  error, message) is shorthand; plain returns become 200 JSON;
  bad credentials -> 401
  era fix --apply auto-repairs E_NOT_EXPORTED/E_NOT_IMPORTED/E_FIELD_TYPE/
    E_ACTION_MODE and E_DUP_NAME, in the graph and in the applied source`);
      return 0;

    case 'init': {
      const dir = resolve(String(args._[1] ?? '.'));
      initApp(dir);
      mkdirSync(join(dir, 'domains', 'app'), { recursive: true });
      writeFileSync(join(dir, 'domains', 'app', 'domain.json'), JSON.stringify({ name: 'app', purpose: '', exports: [], imports: [] }, null, 2) + '\n');
      out(`initialized era app at ${dir}`);
      return 0;
    }

    case 'map': {
      const app = loadApp(root);
      const v = l0(app);
      record(root, { cmd: 'map', contextTokens: v.tokens });
      out(v.text);
      if (args.json) jout({ tokens: v.tokens });
      return 0;
    }

    case 'domain': {
      const name = String(args._[1] ?? '');
      const v = l1(loadApp(root), name);
      record(root, { cmd: 'domain', contextTokens: v.tokens });
      out(v.text);
      if (args.json) jout({ tokens: v.tokens });
      return 0;
    }

    case 'context': {
      const target = String(args._[1] ?? '');
      const budget = Number(args.budget ?? 2000);
      const since = args.since !== undefined ? Number(args.since) : undefined;
      const v = l2(loadApp(root), target, budget, since);
      record(root, { cmd: 'context', contextTokens: v.tokens });
      out(v.text);
      if (v.cursor) out(`# cursor: ${v.cursor}`);
      if (args.json) jout({ tokens: v.tokens, cursor: v.cursor });
      return 0;
    }

    case 'apply': {
      const file = String(args._[1] ?? '');
      const src = file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(file), 'utf8');
      let r;
      try {
        r = applySource(root, src, {
          format: args.format as 'slice' | 'jsonpatch' | undefined,
          domain: args.domain as string | undefined,
          check: args['no-check'] !== true,
          file: file === '-' ? undefined : resolve(file),
        });
      } catch (e) {
        if (e instanceof GraphError && e.code === 'E_DUP_NAME' && file !== '-') e.repair += ', or run era fix --apply';
        throw e;
      }
      out(`applied ${r.ops} ops -> rev ${r.app.rev}`);
      for (const e of r.errors) out(`  ${e.code}: ${e.message}`);
      return r.errors.length ? 1 : 0;
    }

    case 'check': {
      const since = args.since !== undefined ? Number(args.since) : undefined;
      const { errors, checked } = checkApp(loadApp(root), root, since);
      if (args.packets || args.json) {
        for (const e of errors) out(packet({ ...e }));
      } else {
        for (const e of errors) out(`${e.code} ${e.node}: ${e.message}`);
      }
      out(errors.length ? `FAIL ${errors.length} error(s) in ${checked} node(s)` : `ok ${checked} node(s) checked`);
      if (errors.length) {
        const repairable = errors.filter(e => ['E_NOT_EXPORTED', 'E_NOT_IMPORTED', 'E_FIELD_TYPE', 'E_ACTION_MODE'].includes(e.code)).length;
        if (repairable) out(`${repairable} auto-repairable — run era fix --apply`);
      }
      if (args.json) jout({ errors, checked });
      return errors.length ? 1 : 0;
    }

    case 'impact': {
      const imp = impact(loadApp(root), args._.slice(1).map(String));
      jout(imp);
      return 0;
    }

    case 'fix': {
      if (args.apply) {
        const r = fixApply(root);
        for (const a of r.applied) out(`fixed ${a.code} ${a.node}: ${a.action}`);
        for (const f of r.sources) out(`updated ${f}`);
        for (const p of r.packets) out(`remaining ${p}`);
        for (const w of r.warnings) out(`warning ${w}`);
        out(r.remaining.length ? `FAIL ${r.remaining.length} unfixable` : `ok all repaired (${r.applied.length} fix(es))`);
        return r.remaining.length ? 1 : 0;
      }
      const { errors } = checkApp(loadApp(root), root);
      for (const e of errors) out(packet(e));
      out(`${errors.length} error(s); run era fix --apply for routine repairs`);
      return errors.length ? 1 : 0;
    }

    case 'verify': {
      const since = args.since !== undefined ? Number(args.since) : undefined;
      const v = await verifyApp(root, { since });
      const vacuous = v.accepts === 0;
      if (args.json) { jout(v); return v.failed || vacuous ? 1 : 0; }
      for (const r of v.receipts) {
        out(`${r.pass ? 'PASS' : 'FAIL'} ${r.accept} (${r.ms.toFixed(1)}ms)`);
        for (const s of r.steps) if (!s.pass) out(`    step ${s.step} ${s.do}: ${s.detail}`);
      }
      out(`${v.passed}/${v.accepts} receipts pass${v.since !== undefined ? ` (since rev ${v.since})` : ''} verify=${v.verifyMs.toFixed(1)}ms`);
      if (vacuous) out('no accept nodes — an app with no accept criteria has proven nothing');
      return v.failed || vacuous ? 1 : 0;
    }

    case 'stats': {
      const s = summarize(root);
      if (args.json) { jout(s); return 0; }
      out(`entries: ${s.entries}`);
      for (const [cmd, c] of Object.entries(s.byCmd))
        out(`  ${cmd}: n=${c.n} wall=${c.wallMs.toFixed(0)}ms verify=${c.verifyMs.toFixed(0)}ms ctxTokens=${c.contextTokens} verifyTokens=${c.verifyTokens}`);
      return 0;
    }

    case 'build': {
      const app = loadApp(root);
      const { errors } = checkApp(app, root);
      if (errors.length) { for (const e of errors) out(`${e.code} ${e.node}: ${e.message}`); return 1; }
      const outDir = resolve(String(args.out ?? 'dist'));
      mkdirSync(outDir, { recursive: true });
      const pkgSrc = new URL('../package.json', import.meta.url).pathname;
      const pkgDir = resolve(pkgSrc, '..');
      const serverJs = `import { serveApp } from ${JSON.stringify(pathToFileURL(join(pkgDir, 'src', 'runtime', 'server.ts')).href)};\nserveApp(${JSON.stringify(root)}, { port: ${Number(args.port ?? 3000)}, host: ${JSON.stringify(args.host ?? '127.0.0.1')} });\n`;
      writeFileSync(join(outDir, 'server.mjs'), serverJs);
      writeFileSync(join(outDir, 'package.json'), JSON.stringify({ name: 'era-app', type: 'module', private: true }, null, 2) + '\n');
      writeFileSync(join(outDir, 'README.md'), `# Era app build\n\nRun: node --experimental-strip-types server.mjs  (Node 22.18+: node server.mjs)\nApp root: ${root}\n`);
      out(`built ${outDir}/server.mjs (app root: ${root})`);
      out(`run: node ${join(outDir, 'server.mjs')}`);
      return 0;
    }

    case 'serve': {
      const port = Number(args.port ?? 3000);
      const { server } = serveApp(root, { port, host: args.host as string | undefined });
      out(`era app serving ${root}`);
      out(`  http://localhost:${port}/  (screens + JSON actions + POST /mcp)`);
      process.on('SIGINT', () => { server.close(); process.exit(0); });
      process.on('SIGTERM', () => { server.close(); process.exit(0); });
      await new Promise(() => {});
      return 0;
    }

    case 'mcp': {
      const engine = openEngine(root);
      const rl = (await import('node:readline')).createInterface({ input: process.stdin });
      let pending = 0, closed = false;
      const maybeExit = () => { if (closed && pending === 0) process.stdout.end(() => process.exit(0)); };
      rl.on('line', line => {
        if (!line.trim()) return;
        pending++;
        handleMcp(root, engine, JSON.parse(line), { graphTools: true })
          .then(reply => { if (reply !== null) process.stdout.write(JSON.stringify(reply) + '\n'); })
          .catch(e => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: (e as Error).message } }) + '\n'))
          .finally(() => { pending--; maybeExit(); });
      });
      rl.on('close', () => { closed = true; maybeExit(); });
      await new Promise(() => {});
      return 0;
    }

    case 'loop': {
      const sub = args._[1];
      if (sub === 'list') { jout(loopList(root)); return 0; }
      if (sub === 'run' || sub === undefined) {
        const r = await runLoop(root, {
          domain: args.domain as string | undefined,
          budgetTokens: args.budget !== undefined ? Number(args.budget) : undefined,
          maxTurns: args.turns !== undefined ? Number(args.turns) : undefined,
          agentCmd: args['agent-cmd'] as string | undefined,
          dryRun: args['dry-run'] === true,
        });
        if (args.json) { jout(r.reviewCard); return r.stopReason === 'all receipts pass' || r.stopReason === 'dry run' ? 0 : 1; }
        out(`loop ${r.loop} domain=${r.domain ?? '-'} stop=${r.stopReason} turns=${r.turns.length} ctxTokens=${r.contextTokens}`);
        for (const t of r.turns) out(`  turn ${t.turn}: ops=${t.opsApplied} checkErr=${t.checkErrors} verify=${t.verifyPassed}/${t.verifyPassed + t.verifyFailed} sig=${t.failureSig.slice(0, 60)}`);
        return r.stopReason === 'all receipts pass' || r.stopReason === 'dry run' ? 0 : 1;
      }
      out(`unknown loop subcommand "${sub}"`);
      return 1;
    }

    case 'tokens': {
      const target = String(args._[1] ?? '');
      const text = target.startsWith('@') ? readFileSync(target.slice(1), 'utf8') : target;
      out(String(countTokens(text)));
      return 0;
    }

    default:
      out(`unknown command "${cmd}" (try era help)`);
      return 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().then(code => process.exit(code)).catch(e => {
    if (e instanceof GraphError) {
      process.stderr.write(`${e.code}: ${e.message}\n`);
      if (e.repair) process.stderr.write(`  fix: ${e.repair}\n`);
      process.exit(1);
    }
    process.stderr.write(`${(e as Error).stack ?? e}\n`);
    process.exit(1);
  });
}
