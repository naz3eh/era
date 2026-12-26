// Token & verification cost ledger (.era/stats.jsonl). Every era command
// appends a line; `era stats` aggregates. Verification tokens and wall time
// are tracked as separate line items per the whitepaper's cost accounting.
import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { countTokens } from './tokens.ts';

export interface StatsEntry {
  ts: string;
  cmd: string;
  task?: string;
  turn?: number;
  uncachedIn?: number;
  cachedIn?: number;
  output?: number;
  contextTokens?: number;
  verifyTokens?: number;
  verifyMs?: number;
  wallMs?: number;
  turns?: number;
  usd?: number;
}

const FILE = (root: string) => join(root, '.era', 'stats.jsonl');

export function record(root: string, e: StatsEntry): void {
  mkdirSync(join(root, '.era'), { recursive: true });
  appendFileSync(FILE(root), JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n');
}

export function readStats(root: string): StatsEntry[] {
  const p = FILE(root);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as StatsEntry);
}

export function summarize(root: string): { entries: number; byCmd: Record<string, { n: number; wallMs: number; verifyMs: number; contextTokens: number; verifyTokens: number }> } {
  const byCmd: Record<string, { n: number; wallMs: number; verifyMs: number; contextTokens: number; verifyTokens: number }> = {};
  const entries = readStats(root);
  for (const e of entries) {
    const c = byCmd[e.cmd] ??= { n: 0, wallMs: 0, verifyMs: 0, contextTokens: 0, verifyTokens: 0 };
    c.n++; c.wallMs += e.wallMs ?? 0; c.verifyMs += e.verifyMs ?? 0;
    c.contextTokens += e.contextTokens ?? 0; c.verifyTokens += e.verifyTokens ?? 0;
  }
  return { entries: entries.length, byCmd };
}

// Wrap a command: measure wall time, record output token cost of emitted text.
export async function timed<T>(root: string | null, cmd: string, fn: () => Promise<T> | T): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    if (root) record(root, { cmd, wallMs: performance.now() - t0 });
  }
}

export function tokensOf(text: string): number { return countTokens(text); }
