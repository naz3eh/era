// Live agent: runs the task through the local `claude` CLI (Claude Code
// headless mode) inside the workspace. Requires the claude binary on PATH
// and an authenticated session (claude.ai login or ANTHROPIC_API_KEY).
//
//   claude -p "<prompt>" --output-format stream-json --verbose \
//     --dangerously-skip-permissions --max-turns <n> [--model <m>] \
//     --strict-mcp-config --disable-slash-commands --setting-sources project
//
// stream-json NDJSON carries per-assistant-message usage. Multi-block
// responses (thinking + text + tool_use) arrive as separate `assistant`
// events sharing one message.id — usage is deduplicated by that id. The
// final `result` event carries the authoritative session totals
// (usage/modelUsage/num_turns/total_cost_usd); assistant events supply the
// per-turn context curve and verification-turn attribution.
//
// MCP is deliberately CLI-only for every stack: --strict-mcp-config with no
// --mcp-config gives all agents an identical zero-MCP environment, and the
// era stack is driven through the standalone `era` CLI on PATH (see
// stacks/era.ts agentPathDirs) rather than `era mcp`.
import { spawn } from 'node:child_process';
import { stopChild } from '../proc.ts';
import type { Agent, AgentResult } from './types.ts';
import type { Task } from '../tasks.ts';
import type { Usage } from '../pricing.ts';

const TIMEOUT_MS = Number(process.env.ERA_AGENT_TIMEOUT_MS ?? 20 * 60 * 1000);

// Commands whose tokens count as verification spend (whitepaper 6.2
// "verification tokens"): era verify/check, next/art builds+checks, curl
// probing, and test/typecheck invocations.
const VERIFY_RE = /\b(?:era\s+(?:verify|check)|next\s+build|npm\s+run\s+build|art\s+(?:check|build|test)|curl|npm\s+test|node\s+--test|pytest|tsc)\b/;

// claude reports unavailable models as a normal result ("There's an issue
// with the selected model ...") — never let that count as success
const MODEL_ERR_RE = /issue with the selected model|may not exist or you may not have access/i;

interface RawUsage {
  input_tokens?: number; inputTokens?: number;
  output_tokens?: number; outputTokens?: number;
  cache_read_input_tokens?: number; cacheReadInputTokens?: number;
  cache_creation_input_tokens?: number; cacheCreationInputTokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  cacheCreationEphemeral5mInputTokens?: number; cacheCreationEphemeral1hInputTokens?: number;
}

function toUsage(u: RawUsage): Usage {
  const cwTotal = u.cache_creation_input_tokens ?? u.cacheCreationInputTokens ?? 0;
  const cw5 = u.cache_creation?.ephemeral_5m_input_tokens ?? u.cacheCreationEphemeral5mInputTokens;
  const cw1 = u.cache_creation?.ephemeral_1h_input_tokens ?? u.cacheCreationEphemeral1hInputTokens;
  const usage: Usage = {
    uncachedInput: u.input_tokens ?? u.inputTokens ?? 0,
    cachedInput: u.cache_read_input_tokens ?? u.cacheReadInputTokens ?? 0,
    output: u.output_tokens ?? u.outputTokens ?? 0,
  };
  if (cw5 !== undefined || cw1 !== undefined) {
    usage.cacheWrite5m = cw5 ?? 0;
    usage.cacheWrite1h = cw1 ?? 0;
  } else if (cwTotal) {
    usage.cacheWrite = cwTotal;
  }
  return usage;
}

function usageTotal(u: Usage): number {
  return u.uncachedInput + u.cachedInput + (u.cacheWrite5m ?? u.cacheWrite ?? 0) + (u.cacheWrite1h ?? 0) + u.output;
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    uncachedInput: a.uncachedInput + b.uncachedInput,
    cachedInput: a.cachedInput + b.cachedInput,
    cacheWrite5m: (a.cacheWrite5m ?? 0) + (b.cacheWrite5m ?? 0),
    cacheWrite1h: (a.cacheWrite1h ?? 0) + (b.cacheWrite1h ?? 0),
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    output: a.output + b.output,
  };
}

export class ClaudeAgent implements Agent {
  name = 'claude';
  model: string;
  // default must be a model the authenticated account can actually use;
  // override with CLAUDE_MODEL (e.g. claude-haiku-4-5 for cheap smoke runs)
  constructor(model = process.env.CLAUDE_MODEL ?? 'claude-opus-4-5') { this.model = model; }

  async run(task: Task, workspace: string, opts: { stack: string; setupDoc?: string; maxTurns?: number; pathDirs?: string[] }): Promise<AgentResult> {
    const t0 = performance.now();
    const notes: string[] = [];
    const prompt = `${opts.setupDoc ? opts.setupDoc + '\n\n' : ''}${task.prompt}`;
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json', '--verbose',
      '--dangerously-skip-permissions',
      '--max-turns', String(opts.maxTurns ?? 40),
      '--model', this.model,
      // identical clean environment for every stack: no ambient MCP servers,
      // skills, slash commands, or user settings
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--setting-sources', 'project',
    ];
    const pathEnv = [...(opts.pathDirs ?? []), process.env.PATH ?? ''].join(':');

    // per-message records, deduplicated by message.id (multi-block responses
    // emit one assistant event per content block with identical usage)
    const msgs = new Map<string, { usage: Usage | null; verify: boolean }>();
    const contextCurve: number[] = [];
    let resultUsage: Usage | null = null;
    let resultTurns: number | null = null;
    let resultOk = false;
    let sawResult = false;
    let reportedCost: number | null = null;
    let resultText = '';

    const code = await new Promise<number>((resolve) => {
      const child = spawn('claude', args, {
        cwd: workspace,
        env: { ...process.env, PATH: pathEnv },
        detached: true, // own process group so stragglers (dev servers) die with it
      });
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
            if (ev?.type === 'assistant') {
              const mid = String(ev?.message?.id ?? ev?.uuid ?? `anon-${msgs.size}`);
              let rec = msgs.get(mid);
              if (!rec) {
                rec = { usage: null, verify: false };
                msgs.set(mid, rec);
                const u = ev?.message?.usage ? toUsage(ev.message.usage as RawUsage) : null;
                rec.usage = u;
                if (u) contextCurve.push(u.uncachedInput + u.cachedInput + (u.cacheWrite5m ?? u.cacheWrite ?? 0) + (u.cacheWrite1h ?? 0));
              }
              // tool calls may arrive on later block-events of the same message
              for (const b of ev?.message?.content ?? []) {
                if (b?.type === 'tool_use') {
                  const cmd = String(b?.input?.command ?? b?.input?.cmd ?? '');
                  if (cmd && VERIFY_RE.test(cmd)) rec.verify = true;
                }
              }
            } else if (ev?.type === 'result') {
              sawResult = true;
              resultOk = ev.subtype === 'success' && ev.is_error !== true && !MODEL_ERR_RE.test(String(ev.result ?? ''));
              resultText = String(ev.result ?? '').slice(0, 500);
              resultTurns = typeof ev.num_turns === 'number' ? ev.num_turns : null;
              if (typeof ev.total_cost_usd === 'number') reportedCost = ev.total_cost_usd;
              if (ev.usage) resultUsage = toUsage(ev.usage as RawUsage);
              else if (ev.modelUsage && typeof ev.modelUsage === 'object') {
                let sum: Usage | null = null;
                for (const m of Object.values(ev.modelUsage)) {
                  const mu = m as RawUsage;
                  const u = toUsage(mu);
                  sum = sum ? addUsage(sum, u) : u;
                }
                resultUsage = sum;
              }
            }
          } catch { /* non-JSON line */ }
        }
      });
      child.stderr.on('data', () => {});
      child.on('close', c => { clearTimeout(timer); void stopChild(child, 500); resolve(c ?? 1); });
      child.on('error', () => { clearTimeout(timer); resolve(127); });
    });
    if (code === 127) notes.push('claude CLI not found on PATH');
    else if (code !== 0) notes.push(`claude exited ${code}`);

    const turns = msgs.size;
    // authoritative totals: result event first, summed messages as fallback
    let usage = resultUsage;
    if (!usage) {
      usage = null;
      for (const rec of msgs.values()) if (rec.usage) usage = usage ? addUsage(usage, rec.usage) : rec.usage;
    }
    // verification-turn attribution: full token cost of messages that ran
    // verify/build/test/curl commands (subset of the session totals)
    let verifyTokens: number | null = null;
    for (const rec of msgs.values()) {
      if (rec.verify && rec.usage) verifyTokens = (verifyTokens ?? 0) + usageTotal(rec.usage);
    }

    if (turns === 0) notes.push('no assistant usage events parsed; token fields may be incomplete');
    if (!sawResult) notes.push('no result event; treating run as failed');
    if (resultTurns !== null && resultTurns !== turns) notes.push(`num_turns mismatch: result=${resultTurns} parsed=${turns}`);
    if (reportedCost !== null) notes.push(`claude-reported cost=$${reportedCost.toFixed(4)}`);
    if (resultText) notes.push(`agent: ${resultText.slice(0, 200)}`);

    return {
      ok: resultOk && sawResult && code === 0,
      turns,
      contextCurve: turns ? contextCurve : null,
      usage: usage ?? null,
      verifyTokens,
      agentWallMs: performance.now() - t0,
      notes,
    };
  }
}
