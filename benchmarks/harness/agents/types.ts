import type { Task } from '../tasks.ts';
import type { Usage } from '../pricing.ts';

export interface AgentResult {
  ok: boolean;                    // agent completed without fatal error
  turns: number | null;           // assistant API turns (null for scripted)
  contextCurve: number[] | null;  // per-turn context size in tokens (live only)
  usage: Usage | null;            // session totals (null for scripted)
  verifyTokens: number | null;    // tokens attributed to verification turns (live only)
  agentWallMs: number;
  notes: string[];
}

export interface Agent {
  name: string;
  model?: string;
  run(task: Task, workspace: string, opts: {
    stack: string;
    setupDoc?: string;
    maxTurns?: number;
    // extra dirs prepended to PATH for the agent's shell (e.g. standalone tools)
    pathDirs?: string[];
  }): Promise<AgentResult>;
}
