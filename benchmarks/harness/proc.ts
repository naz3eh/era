// Process-group lifecycle helpers for spawned servers/agents.
// All benchmark spawns use `detached: true` so the child leads its own
// process group; stopChild then signals the whole group so grandchildren
// (next-server workers, art dev children, agent-spawned dev servers) cannot
// leak across runs and cause EADDRINUSE.
import type { ChildProcess } from 'node:child_process';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function groupAlive(pid: number): boolean {
  try { process.kill(-pid, 0); return true; } catch { return false; }
}

function signalGroup(pid: number, sig: NodeJS.Signals): void {
  try { process.kill(-pid, sig); }
  catch { try { process.kill(pid, sig); } catch { /* already gone */ } }
}

// SIGTERM the process group, wait up to graceMs for it to empty, then
// SIGKILL. Safe to call after the leader exited — the group id stays valid
// while any member survives, which is exactly the leak case we must reap.
export async function stopChild(child: ChildProcess, graceMs = 4000): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || !groupAlive(pid)) return;
  signalGroup(pid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return;
    await sleep(50);
  }
  signalGroup(pid, 'SIGKILL');
  // brief drain so the port is actually released before the next run binds
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline && groupAlive(pid)) await sleep(25);
}
