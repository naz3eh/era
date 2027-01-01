// Run metrics schema + aggregation (whitepaper 6.2). Every run records the
// full field set; fields an agent/stack cannot measure are null, never
// estimated.
import type { Usage } from './pricing.ts';
import { costUsd } from './pricing.ts';

export interface StepResultLite { i: number; ok: boolean; ms: number; error?: string }

export interface RunResult {
  task: string; stack: string; run: number; agent: string; model?: string;
  // agent-side accounting
  usage: Usage | null;              // null for scripted (no LLM)
  turns: number | null;
  contextCurve: number[] | null;    // cumulative input tokens per turn (live only)
  agentWallMs: number;
  costUsd: number | null;
  // deterministic verification
  buildOk: boolean; buildWallMs: number;
  verifyWallMs: number | null;      // stack-native verify (era verify / art check / next build)
  verifyOk: boolean | null;
  verifyTokens: number | null;      // tokens spent consuming verify output (live era only)
  // held-back acceptance
  acceptancePass: boolean | null;
  acceptanceSteps: StepResultLite[];
  acceptanceWallMs: number | null;
  // bookkeeping
  notes: string[];
}

export interface StackSummary {
  stack: string; runs: number;
  passRate: number | null;          // mean fraction of acceptance steps passed
  tasksPassed: number;
  totalCostUsd: number | null;
  meanTurns: number | null;
  meanAgentWallMs: number;
  meanVerifyWallMs: number | null;
  meanAcceptanceWallMs: number | null;
}

export function aggregate(results: RunResult[]): StackSummary[] {
  const byStack = new Map<string, RunResult[]>();
  for (const r of results) {
    if (!byStack.has(r.stack)) byStack.set(r.stack, []);
    byStack.get(r.stack)!.push(r);
  }
  const mean = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const sum = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  };
  return [...byStack.entries()].map(([stack, rs]) => ({
    stack,
    runs: rs.length,
    passRate: mean(rs.map(r => r.acceptanceSteps.length ? r.acceptanceSteps.filter(s => s.ok).length / r.acceptanceSteps.length : null)),
    tasksPassed: rs.filter(r => r.acceptancePass).length,
    totalCostUsd: sum(rs.map(r => r.costUsd)),
    meanTurns: mean(rs.map(r => r.turns)),
    meanAgentWallMs: mean(rs.map(r => r.agentWallMs)) ?? 0,
    meanVerifyWallMs: mean(rs.map(r => r.verifyWallMs)),
    meanAcceptanceWallMs: mean(rs.map(r => r.acceptanceWallMs)),
  }));
}

export function finalizeUsage(u: Usage, model: string) {
  return { ...u, costUsd: costUsd(u, model) };
}
