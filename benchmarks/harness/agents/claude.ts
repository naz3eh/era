// Live agent: runs the task through the local `claude` CLI (Claude Code
// headless mode) inside the workspace. Requires the claude binary on PATH
// and an authenticated session (claude.ai login or ANTHROPIC_API_KEY).
//
//   claude -p "<prompt>" --output-format stream-json --verbose \
//     --dangerously-skip-permissions --max-turns <n> [--model <m>]
//
// stream-json NDJSON carries per-assistant-message usage, giving real
// uncached/cached input, output, turn count, and the context growth curve.
import { spawn } from 'node:child_process';
import type { Agent, AgentResult } from './types.ts';
import type { Task } from '../tasks.ts';
import type { Usage } from '../pricing.ts';

const TIMEOUT_MS = Number(process.env.ERA_AGENT_TIMEOUT_MS ?? 20 * 60 * 1000);

export class ClaudeAgent implements Agent {
  name = 'claude';
  model: string;
  constructor(model = process.env.CLAUDE_MODEL ?? 'claude-sonnet-4-5') { this.model = model; }

  async run(task: Task, workspace: string, opts: { stack: string; setupDoc?: string; maxTurns?: number }): Promise<AgentResult> {
    const t0 = performance.now();
    const notes: string[] = [];
    const prompt = `${opts.setupDoc ? opts.setupDoc + '\n\n' : ''}${task.prompt}`;
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json', '--verbose',
      '--dangerously-skip-permissions',
      '--max-turns', String(opts.maxTurns ?? 40),
      '--model', this.model,
    ];
    const usage: Usage = { uncachedInput: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
    const contextCurve: number[] = [];
    let turns = 0, ok = false, resultText = '';

    const code = await new Promise<number>((resolve) => {
      const child = spawn('claude', args, { cwd: workspace, env: process.env });
      let buf = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); notes.push('agent timeout'); }, TIMEOUT_MS);
      child.stdout.on('data', d => {
        buf += d.toString();
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line);
            const u = ev?.message?.usage ?? ev?.usage;
            if (ev?.type === 'assistant' && u) {
              turns++;
              const inp = u.input_tokens ?? 0;
              const cr = u.cache_read_input_tokens ?? 0;
              const cw = u.cache_creation_input_tokens ?? 0;
              const out = u.output_tokens ?? 0;
              usage.uncachedInput += inp; usage.cachedInput += cr; usage.cacheWrite = (usage.cacheWrite ?? 0) + cw; usage.output += out;
              contextCurve.push(usage.uncachedInput + usage.cachedInput + (usage.cacheWrite ?? 0));
            }
            if (ev?.type === 'result') { ok = ev.subtype !== 'error'; resultText = String(ev.result ?? '').slice(0, 500); }
          } catch { /* non-JSON line */ }
        }
      });
      child.stderr.on('data', () => {});
      child.on('close', c => { clearTimeout(timer); resolve(c ?? 1); });
      child.on('error', () => { clearTimeout(timer); resolve(127); });
    });
    if (code === 127) notes.push('claude CLI not found on PATH');
    else if (code !== 0) notes.push(`claude exited ${code}`);
    if (turns === 0) notes.push('no usage events parsed; token fields may be incomplete');
    if (resultText) notes.push(`agent: ${resultText.slice(0, 200)}`);
    return { ok: ok && code === 0, turns, contextCurve, usage: turns ? usage : null, agentWallMs: performance.now() - t0, notes };
  }
}
