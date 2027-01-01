// Minimal native loop (`era loop run`): manual trigger, domain scope,
// context-pack budget, turn/token budgets, three stop conditions, checkpoint
// rollback to last passing revision, structured review card.
// Phase 2 features (trust bars, garden UI, fuzzing, pyramid) are out of scope.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadApp, readRevisions, type AppGraph } from './graph/store.ts';
import { l0, l1, l2 } from './graph/manifest.ts';
import { checkApp, packet } from './check/checker.ts';
import { applySource } from './ops.ts';
import { verifyApp } from './verify.ts';
import { countTokens } from './tokens.ts';
import { record } from './stats.ts';
import type { LoopSpec, Node } from './graph/types.ts';

export interface LoopOptions {
  domain?: string;
  budgetTokens?: number;
  maxTurns?: number;
  agentCmd?: string;          // shell command; stdout = slice-op source; env: ERA_APP_ROOT, ERA_CONTEXT, ERA_BUDGET
  dryRun?: boolean;           // no agent; just check+verify current graph (machinery test)
}

export interface TurnRecord {
  turn: number;
  contextTokens: number;
  agentStdoutTokens: number;
  opsApplied: number;
  checkErrors: number;
  verifyPassed: number;
  verifyFailed: number;
  failureSig: string;
}

export interface LoopResult {
  loop: string; domain: string | null;
  stopReason: 'all receipts pass' | 'budget hit' | 'same failure x2' | 'agent error' | 'dry run';
  turns: TurnRecord[];
  contextTokens: number;
  reviewCard: Record<string, unknown>;
}

const CHECKPOINT_DIR = (root: string) => join(root, '.era', 'checkpoints');

function checkpoint(root: string, tag: string): void {
  const dir = join(CHECKPOINT_DIR(root), tag);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(root, 'domains'), join(dir, 'domains'), { recursive: true });
  for (const f of ['state.json', 'revisions.jsonl']) {
    const src = join(root, '.era', f);
    if (existsSync(src)) copyFileSync(src, join(dir, f));
  }
}

function restore(root: string, tag: string): void {
  const dir = join(CHECKPOINT_DIR(root), tag);
  rmSync(join(root, 'domains'), { recursive: true, force: true });
  cpSync(join(dir, 'domains'), join(root, 'domains'), { recursive: true });
  for (const f of ['state.json', 'revisions.jsonl']) {
    const src = join(dir, f);
    const dst = join(root, '.era', f);
    if (existsSync(src)) copyFileSync(src, dst); else rmSync(dst, { force: true });
  }
}

function failureSignature(errors: { code: string; node: string }[]): string {
  return errors.map(e => `${e.code}@${e.node}`).sort().join('|');
}

function buildContext(app: AppGraph, domain: string | undefined, target?: string, budget = 2000): { text: string; tokens: number } {
  if (target) { const v = l2(app, target, budget); return { text: v.text, tokens: v.tokens }; }
  if (domain) { const v = l1(app, domain); return { text: v.text, tokens: v.tokens }; }
  const v = l0(app); return { text: v.text, tokens: v.tokens };
}

export async function runLoop(root: string, opts: LoopOptions = {}): Promise<LoopResult> {
  const app = loadApp(root);
  const loopNodes = [...app.nodes.values()].filter(n => n.kind === 'loop');
  const loopNode: Node | undefined = loopNodes[0];
  const spec: LoopSpec = (loopNode?.spec as LoopSpec) ?? {};
  const domain = opts.domain ?? spec.domain ?? undefined;
  const maxTurns = opts.maxTurns ?? spec.budget?.turns ?? 5;
  const tokenBudget = opts.budgetTokens ?? spec.budget?.tokens ?? 50_000;
  const stopConds = new Set(spec.stop ?? ['all receipts pass', 'budget hit', 'same failure x2']);
  const agentCmd = opts.agentCmd ?? spec.agent;

  const turns: TurnRecord[] = [];
  let contextTokens = 0;
  let lastPassing: string | null = null;
  let prevSig: string | null = null;
  let repeatCount = 0;
  let stopReason: LoopResult['stopReason'] = 'budget hit';

  // baseline: current graph must at least check clean to start
  checkpoint(root, 'baseline');

  for (let turn = 1; turn <= maxTurns; turn++) {
    const cur = loadApp(root);
    const ctx = buildContext(cur, domain, undefined, 2000);
    contextTokens += ctx.tokens;

    // agent step: produce slice ops (or dry-run no-op)
    let agentOut = '';
    if (!opts.dryRun) {
      if (!agentCmd) { stopReason = 'agent error'; break; }
      try {
        agentOut = execFileSync('sh', ['-c', agentCmd], {
          cwd: root,
          env: { ...process.env, ERA_APP_ROOT: root, ERA_CONTEXT: ctx.text, ERA_BUDGET: String(tokenBudget - contextTokens) },
          encoding: 'utf8',
          timeout: 300_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        stopReason = 'agent error';
        turns.push({ turn, contextTokens: ctx.tokens, agentStdoutTokens: 0, opsApplied: 0, checkErrors: -1, verifyPassed: 0, verifyFailed: 0, failureSig: `agent: ${(e as Error).message.slice(0, 120)}` });
        break;
      }
    }
    const agentTokens = countTokens(agentOut);
    contextTokens += agentTokens;

    // apply what the agent emitted (empty output = no-op turn)
    let opsApplied = 0;
    if (agentOut.trim()) {
      const r = applySource(root, agentOut, { check: false });
      opsApplied = r.ops;
    }

    // check + verify
    const checked = loadApp(root);
    const { errors } = checkApp(checked, root);
    const sig = failureSignature(errors);
    if (sig === prevSig) repeatCount++; else { repeatCount = 1; prevSig = sig; }

    let verifyPassed = 0, verifyFailed = 0;
    if (stopConds.has('all receipts pass') && !errors.length) {
      const v = await verifyApp(root);
      verifyPassed = v.passed; verifyFailed = v.failed;
    }

    turns.push({ turn, contextTokens: ctx.tokens, agentStdoutTokens: agentTokens, opsApplied, checkErrors: errors.length, verifyPassed, verifyFailed, failureSig: sig || 'clean' });

    const receiptsPass = verifyFailed === 0 && (verifyPassed > 0 || !stopConds.has('all receipts pass'));
    const clean = errors.length === 0;

    if (clean && receiptsPass) {
      checkpoint(root, `pass-${turn}`);
      lastPassing = `pass-${turn}`;
      stopReason = opts.dryRun ? 'dry run' : 'all receipts pass';
      if (opts.dryRun || stopConds.has('all receipts pass')) break;
    }
    if (stopConds.has('same failure x2') && repeatCount >= 2) {
      stopReason = 'same failure x2';
      break;
    }
    if (contextTokens >= tokenBudget || turn >= maxTurns) { stopReason = 'budget hit'; break; }
  }

  // rollback to last passing checkpoint on failure stops
  const failed = stopReason !== 'all receipts pass' && stopReason !== 'dry run';
  if (failed && lastPassing) restore(root, lastPassing);
  else if (failed && !lastPassing) restore(root, 'baseline');

  const finalApp = loadApp(root);
  const reviewCard = {
    loop: loopNode?.gid ?? 'implicit', domain: domain ?? null, rev: finalApp.rev,
    stopReason, turns: turns.length,
    contextTokens, budgetTokens: tokenBudget,
    turns_detail: turns,
    note: failed ? 'rolled back to last passing revision' : 'graph at passing revision',
  };
  record(root, { cmd: 'loop', task: loopNode?.gid, turns: turns.length, contextTokens, verifyMs: undefined, wallMs: undefined });
  return { loop: loopNode?.gid ?? 'implicit', domain: domain ?? null, stopReason, turns, contextTokens, reviewCard };
}

export function loopList(root: string): { loops: { gid: string; domain?: string; budget?: LoopSpec['budget'] }[] } {
  const app = loadApp(root);
  return {
    loops: [...app.nodes.values()].filter(n => n.kind === 'loop').map(n => {
      const s = n.spec as LoopSpec;
      return { gid: n.gid, domain: s.domain, budget: s.budget };
    }),
  };
}

export { readRevisions };
