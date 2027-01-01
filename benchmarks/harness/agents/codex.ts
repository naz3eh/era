// Live agent: runs the task through the `codex` CLI (OpenAI Codex headless
// exec mode) inside the workspace. Requires codex auth (ChatGPT login or
// OPENAI_API_KEY in ~/.codex/auth.json). The CLI runs via npx with a pinned
// version so no global install is needed.
//
//   codex exec --json --ephemeral --skip-git-repo-check \
//     -s workspace-write --dangerously-bypass-approvals-and-sandbox \
//     -C <workspace> --model <m> -
//
// --json emits JSONL events: item.completed entries (agent_message,
// command_execution) plus a turn.completed carrying cumulative usage
// {input_tokens, cached_input_tokens, cache_write_input_tokens,
// output_tokens}. input_tokens INCLUDES cached tokens (OpenAI reports
// cached as a subset), so uncached = input - cached.
//
// Divergence from the claude agent: codex emits usage only per-turn (in
// practice once per exec run), not per assistant message — there is no
// per-turn context curve and no way to attribute tokens to verification
// commands. verifyTokens/contextCurve are null for codex runs; cost and
// session totals remain exact.
import { spawn } from 'node:child_process';
import { stopChild } from '../proc.ts';
import type { Agent, AgentResult } from './types.ts';
import type { Task } from '../tasks.ts';
import type { Usage } from '../pricing.ts';

const TIMEOUT_MS = Number(process.env.ERA_AGENT_TIMEOUT_MS ?? 20 * 60 * 1000);
const CODEX_PKG = process.env.CODEX_PKG ?? '@openai/codex@0.180.0';

// same verification-command regex as the claude agent (kept for parity even
// though per-command attribution is unavailable — used for the note count)
const VERIFY_RE = /\b(?:era\s+(?:verify|check)|next\s+build|npm\s+run\s+build|art\s+(?:check|build|test)|curl|npm\s+test|node\s+--test|pytest|tsc)\b/;

interface CodexUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
}

function toUsage(u: CodexUsage): Usage {
  const input = u.input_tokens ?? 0;
  const cached = u.cached_input_tokens ?? 0;
  return {
    uncachedInput: Math.max(0, input - cached),
    cachedInput: cached,
    cacheWrite: u.cache_write_input_tokens ?? 0,
    output: u.output_tokens ?? 0,
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    uncachedInput: a.uncachedInput + b.uncachedInput,
    cachedInput: a.cachedInput + b.cachedInput,
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    output: a.output + b.output,
  };
}

export class CodexAgent implements Agent {
  name = 'codex';
  model: string;
  // default is the account's configured flagship; override with CODEX_MODEL
  // (e.g. gpt-6.2-sol for cheap smoke runs)
  constructor(model = process.env.CODEX_MODEL ?? 'gpt-6.3-astra') { this.model = model; }

  async run(task: Task, workspace: string, opts: { stack: string; setupDoc?: string; maxTurns?: number; pathDirs?: string[] }): Promise<AgentResult> {
    const t0 = performance.now();
    const notes: string[] = [];
    const prompt = `${opts.setupDoc ? opts.setupDoc + '\n\n' : ''}${task.prompt}`;
    const args = [
      '-y', CODEX_PKG, 'exec',
      '--json', '--ephemeral', '--skip-git-repo-check',
      '-s', 'workspace-write',
      // throwaway benchmark workspaces are externally isolated; matches the
      // claude agent's --dangerously-skip-permissions posture
      '--dangerously-bypass-approvals-and-sandbox',
      '-C', workspace,
      '--model', this.model,
      '-', // prompt on stdin (avoids ARG_MAX)
    ];
    const pathEnv = [...(opts.pathDirs ?? []), process.env.PATH ?? ''].join(':');

    let usage: Usage | null = null;
    let sawTurnCompleted = false;
    let items = 0;
    let verifyCommands = 0;
    let finalText = '';
    let errorText = '';

    const code = await new Promise<number>((resolve) => {
      const child = spawn('npx', args, {
        cwd: workspace,
        env: { ...process.env, PATH: pathEnv },
        detached: true, // own process group so stragglers (dev servers) die with it
      });
      child.stdin.write(prompt);
      child.stdin.end();
      let buf = '';
      const timer = setTimeout(() => { void stopChild(child, 0); notes.push('agent timeout'); }, TIMEOUT_MS);
      child.stdout.on('data', d => {
        buf += d.toString();
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line);
            if (ev?.type === 'item.completed') {
              const it = ev.item ?? {};
              if (it.type === 'command_execution') {
                items++;
                if (VERIFY_RE.test(String(it.command ?? ''))) verifyCommands++;
              } else if (it.type === 'agent_message') {
                items++;
                if (it.phase === 'final_answer') finalText = String(it.text ?? '').slice(0, 500);
              }
            } else if (ev?.type === 'turn.completed') {
              sawTurnCompleted = true;
              const u = toUsage((ev.usage ?? {}) as CodexUsage);
              usage = usage ? addUsage(usage, u) : u;
            } else if (ev?.type === 'error' || ev?.type === 'turn.failed') {
              errorText = JSON.stringify(ev).slice(0, 200);
            }
          } catch { /* non-JSON line */ }
        }
      });
      child.stderr.on('data', () => {});
      child.on('close', c => { clearTimeout(timer); void stopChild(child, 500); resolve(c ?? 1); });
      child.on('error', () => { clearTimeout(timer); resolve(127); });
    });
    if (code === 127) notes.push('codex CLI (npx) not found');
    else if (code !== 0) notes.push(`codex exited ${code}`);

    if (!sawTurnCompleted) notes.push('no turn.completed event; treating run as failed');
    if (verifyCommands) notes.push(`${verifyCommands} verification command(s) observed (per-turn attribution unsupported)`);
    if (errorText) notes.push(`error event: ${errorText}`);
    if (finalText) notes.push(`agent: ${finalText.slice(0, 200)}`);

    return {
      ok: sawTurnCompleted && code === 0 && !errorText,
      turns: items > 0 ? items : null,
      contextCurve: null, // codex emits no per-message usage
      usage,
      verifyTokens: null, // per-turn attribution unsupported by codex exec
      agentWallMs: performance.now() - t0,
      notes,
    };
  }
}
