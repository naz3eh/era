// Benchmark harness runner (whitepaper 6.1/6.2).
//
//   node --experimental-strip-types benchmarks/harness/runner.ts \
//     [--stack era|nextjs|artscript|all] [--task todo|booking|dashboard|crud-auth|all] \
//     [--runs N] [--agent scripted|claude] [--port-base N] [--out FILE]
//
// Per (task, stack, run): prepare -> agent -> build -> verify -> start ->
// held-back HTTP acceptance -> metrics row. Deterministic/offline by
// default (scripted agent); --agent claude runs the live Claude Code CLI.
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS, type Task, type Step } from './tasks.ts';
import { runAcceptance, loadRouteMap } from './contract.ts';
import { aggregate, type RunResult } from './metrics.ts';
import { costUsd, type Usage } from './pricing.ts';
import { ScriptedAgent } from './agents/scripted.ts';
import { ClaudeAgent } from './agents/claude.ts';
import { CodexAgent } from './agents/codex.ts';
import type { Agent } from './agents/types.ts';
import { EraAdapter } from './stacks/era.ts';
import { NextJsAdapter } from './stacks/nextjs.ts';
import { ArtScriptAdapter } from './stacks/artscript.ts';
import type { StackAdapter } from './stacks/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name: string, dflt?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const STACKS: Record<string, () => StackAdapter> = {
  era: () => new EraAdapter(),
  nextjs: () => new NextJsAdapter(),
  artscript: () => new ArtScriptAdapter(),
};

async function runOne(task: Task, stackName: string, runIdx: number, agent: Agent, port: number): Promise<RunResult> {
  const adapter = STACKS[stackName]();
  const ws = mkdtempSync(join(tmpdir(), `era-bench-${task.id}-${stackName}-`));
  const notes: string[] = [];
  const row: RunResult = {
    task: task.id, stack: stackName, run: runIdx, agent: agent.name, model: agent.model,
    usage: null, turns: null, contextCurve: null, agentWallMs: 0, costUsd: null,
    buildOk: false, buildWallMs: 0, verifyWallMs: null, verifyOk: null, verifyTokens: null,
    acceptancePass: null, acceptanceSteps: [], acceptanceWallMs: null, notes,
  };
  try {
    const prep = await adapter.prepare(ws, task);
    notes.push(...prep.notes.map(n => `prepare: ${n}`));
    if (!prep.ok) { notes.push('prepare failed'); return row; }

    const a = await agent.run(task, ws, {
      stack: stackName,
      setupDoc: adapter.setupDoc(task),
      maxTurns: Number(arg('max-turns', '40')),
      pathDirs: adapter.agentPathDirs?.() ?? [],
    });
    row.agentWallMs = a.agentWallMs; row.turns = a.turns; row.contextCurve = a.contextCurve;
    row.usage = a.usage;
    row.costUsd = a.usage && agent.model ? costUsd(a.usage, agent.model) : null;
    if (a.usage && agent.model && row.costUsd === null) notes.push(`no published pricing for model ${agent.model}; costUsd left null`);
    notes.push(...a.notes);
    if (!a.ok) { notes.push('agent reported failure'); /* still try build */ }

    const build = await adapter.build(ws);
    row.buildOk = build.ok; row.buildWallMs = build.wallMs;
    if (!build.ok) notes.push(`build failed: ${build.log.slice(-200)}`);

    const ver = await adapter.verify(ws);
    row.verifyOk = ver.ok; row.verifyWallMs = ver.verifyWallMs ?? ver.wallMs;
    // agent-attributed verification tokens take precedence; stack verify is
    // deterministic and reports no tokens of its own
    row.verifyTokens = a.verifyTokens ?? ver.tokens;
    notes.push(...ver.notes);

    const srv = await adapter.start(ws, port);
    if (!srv.ok) { notes.push(...srv.notes.map(n => `start: ${n}`)); return row; }
    try {
      const stepsPath = join(HERE, task.acceptance);
      const steps = JSON.parse(readFileSync(stepsPath, 'utf8')) as Step[];
      const routes = loadRouteMap(stackName, task.id);
      const acc = await runAcceptance(srv.baseUrl!, steps, routes);
      row.acceptancePass = acc.pass; row.acceptanceWallMs = acc.wallMs;
      row.acceptanceSteps = acc.steps.map(s => ({ i: s.i, ok: s.ok, ms: Math.round(s.ms * 10) / 10, error: s.error }));
      const failed = acc.steps.filter(s => !s.ok);
      if (failed.length) notes.push(`acceptance ${acc.steps.filter(s => s.ok).length}/${acc.steps.length} ok; first failure step ${failed[0].i}: ${failed[0].error ?? ''}`);
    } finally {
      await srv.stop?.();
    }
  } catch (e) {
    notes.push(`runner error: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    // always reap the run workspace and any per-run tool dirs — nextjs
    // workspaces carry node_modules/.next, and leaked temp dirs break
    // repeated --runs on the same port-base. ERA_BENCH_KEEP_WS=1 preserves
    // the workspace for debugging failed runs.
    if (!process.env.ERA_BENCH_KEEP_WS) {
      try { rmSync(ws, { recursive: true, force: true }); } catch { /* best effort */ }
    } else notes.push(`workspace kept: ${ws}`);
    adapter.dispose?.();
  }
  return row;
}

async function main() {
  const stackArg = arg('stack', 'era')!;
  const taskArg = arg('task', 'all')!;
  const runs = Number(arg('runs', '1'));
  const agentName = arg('agent', 'scripted')!;
  const portBase = Number(arg('port-base', '4300'));
  const out = arg('out', join(HERE, 'results', `harness-${new Date().toISOString().replace(/[:.]/g, '-')}.json`))!;

  const stacks = stackArg === 'all' ? Object.keys(STACKS) : [stackArg];
  for (const s of stacks) if (!STACKS[s]) { console.error(`unknown stack ${s}`); process.exit(2); }
  const tasks = taskArg === 'all' ? TASKS : TASKS.filter(t => t.id === taskArg);
  if (!tasks.length) { console.error(`unknown task ${taskArg}`); process.exit(2); }
  const agent: Agent = agentName === 'claude' ? new ClaudeAgent() : agentName === 'codex' ? new CodexAgent() : new ScriptedAgent();
  if (agentName === 'claude' || agentName === 'codex') console.log(`live agent: ${agentName} ${agent.model} (needs authenticated ${agentName} CLI)`);

  const results: RunResult[] = [];
  let port = portBase;
  for (const task of tasks) {
    for (const stack of stacks) {
      for (let r = 1; r <= runs; r++) {
        process.stderr.write(`[${task.id}/${stack} run ${r}] `);
        const row = await runOne(task, stack, r, agent, port++);
        results.push(row);
        const acc = row.acceptancePass === null ? 'n/a' : row.acceptancePass ? 'PASS' : 'FAIL';
        console.log(`${acc} build=${row.buildOk ? 'ok' : 'x'} verify=${row.verifyOk === null ? 'n/a' : row.verifyOk ? 'ok' : 'x'} agent=${(row.agentWallMs / 1000).toFixed(1)}s acc=${row.acceptanceWallMs === null ? '-' : (row.acceptanceWallMs / 1000).toFixed(1)}s${row.costUsd !== null ? ` cost=$${row.costUsd.toFixed(4)}` : ''}`);
        for (const n of row.notes.slice(-2)) console.log(`    note: ${n}`);
      }
    }
  }

  const summary = aggregate(results);
  const doc = { generatedAt: new Date().toISOString(), agent: agentName, model: agent.model ?? null, runs, stacks, tasks: tasks.map(t => t.id), results, summary };
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
  console.log(`\nwrote ${out}`);
  console.log('\nsummary:');
  for (const s of summary) console.log(`  ${s.stack.padEnd(10)} runs=${s.runs} passRate=${s.passRate === null ? 'n/a' : (s.passRate * 100).toFixed(0) + '%'} tasksPassed=${s.tasksPassed} cost=${s.totalCostUsd === null ? 'n/a' : '$' + s.totalCostUsd.toFixed(4)} verifyWall=${s.meanVerifyWallMs === null ? 'n/a' : s.meanVerifyWallMs.toFixed(0) + 'ms'} accWall=${s.meanAcceptanceWallMs === null ? 'n/a' : s.meanAcceptanceWallMs.toFixed(0) + 'ms'}`);
}

main().catch(e => { console.error(e); process.exit(1); });
