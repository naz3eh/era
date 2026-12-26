import type { Task } from '../tasks.ts';
import type { Usage } from '../pricing.ts';

export interface AgentResult {
  ok: boolean;                    // agent completed without fatal error
  turns: number | null;           // assistant turns (null for scripted)
  contextCurve: number[] | null;  // cumulative input tokens per turn (live only)
  usage: Usage | null;            // null for scripted: no LLM involved
  agentWallMs: number;
  notes: string[];
}

export interface Agent {
  name: string;
  model?: string;
  run(task: Task, workspace: string, opts: { stack: string; setupDoc?: string; maxTurns?: number }): Promise<AgentResult>;
}
