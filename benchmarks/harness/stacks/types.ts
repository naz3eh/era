import type { Task } from '../tasks.ts';

export interface PrepResult { ok: boolean; notes: string[] }
export interface BuildResult { ok: boolean; wallMs: number; log: string }
export interface VerifyResult { ok: boolean | null; wallMs: number; verifyWallMs?: number; tokens: number | null; notes: string[] }
// stop() must reap the whole server process group (detached spawn) so no
// server survives into the next run; it may be async so callers can await
// the port actually being released.
export interface ServerHandle { ok: boolean; baseUrl?: string; stop?: () => void | Promise<void>; notes: string[] }

export interface StackAdapter {
  name: string;
  // docs injected into the agent prompt (setup context, not task spec);
  // task-aware so each stack can name its concrete routes for this app
  setupDoc(task?: Task): string;
  // scaffold baseline files into the empty workspace (before agent runs)
  prepare(workspace: string, task: Task): Promise<PrepResult>;
  // dirs prepended to PATH for the agent's shell (standalone tools that must
  // not leak repo paths); called once per run before agent.run
  agentPathDirs?(): string[];
  // deterministic build after the agent finishes
  build(workspace: string): Promise<BuildResult>;
  // stack-native verification; verifyWallMs feeds the ledger
  verify(workspace: string): Promise<VerifyResult>;
  // start the app server for held-back HTTP acceptance
  start(workspace: string, port: number): Promise<ServerHandle>;
  // release any per-run resources (e.g. temp tool dirs) after the run
  dispose?(): void;
}
