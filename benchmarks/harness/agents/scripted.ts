// Deterministic offline agent: replays the canned reference solution for
// (stack, task) from reference/<stack>/<task>/ into the workspace. No LLM
// is involved, so token/cost/turn fields are null — dry-run results measure
// only the deterministic pipeline (build, verify, acceptance, wall times).
import { cpSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Agent, AgentResult } from './types.ts';
import type { Task } from '../tasks.ts';

const REF = join(dirname(fileURLToPath(import.meta.url)), '..', 'reference');

export class ScriptedAgent implements Agent {
  name = 'scripted';
  async run(task: Task, workspace: string, opts: { stack: string }): Promise<AgentResult> {
    const t0 = performance.now();
    const src = join(REF, opts.stack, task.id);
    if (!existsSync(src)) {
      return { ok: false, turns: null, contextCurve: null, usage: null, verifyTokens: null, agentWallMs: performance.now() - t0, notes: [`no reference solution at ${src}`] };
    }
    cpSync(src, workspace, { recursive: true });
    return { ok: true, turns: null, contextCurve: null, usage: null, verifyTokens: null, agentWallMs: performance.now() - t0, notes: ['replayed reference solution (no LLM)'] };
  }
}
