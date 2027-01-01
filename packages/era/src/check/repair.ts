// Root-cause auto-repair: `era fix --apply` applies routine mechanical
// repairs inside the framework (zero agent tokens). Repairs fix the node
// that produced the error, never suppress the symptom.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countTokens } from '../tokens.ts';
import { GraphError, loadApp, mutate, type AppGraph } from '../graph/store.ts';
import { applyOps, applySource, parseSource, type Op } from '../ops.ts';
import { editSources, listSources, sourcePath, type SourceEdit } from '../sources.ts';
import { checkApp, type CheckError } from './checker.ts';
import { resolveRef } from '../graph/refs.ts';
import type { ActionSpec, EntitySpec, Kind, Node } from '../graph/types.ts';

export interface FixResult {
  applied: { code: string; node: string; action: string }[];
  remaining: CheckError[];
  packets: string[];
  sources: string[];   // source files the repairs were written back to
  warnings: string[];  // ways the source still differs from the fixed graph
}

function writeDomainManifest(root: string, domain: string, patch: { exports?: string[]; imports?: string[] }) {
  const p = join(root, 'domains', domain, 'domain.json');
  const cur = JSON.parse(readFileSync(p, 'utf8'));
  if (patch.exports) cur.exports = [...new Set([...(cur.exports ?? []), ...patch.exports])];
  if (patch.imports) cur.imports = [...new Set([...(cur.imports ?? []), ...patch.imports])];
  writeFileSync(p, JSON.stringify(cur, null, 2) + '\n');
}

interface Repair { action: string; edit: SourceEdit; graph: () => void }

// Work out one root-cause repair for an error: how to change the graph, and
// the matching edit to the source it was built from.
function planRepair(root: string, app: AppGraph, e: CheckError): Repair | null {
  const node = app.nodes.get(e.node) ?? [...app.nodes.values()].find(n => n.gid === e.node);
  switch (e.code) {
    case 'E_NOT_EXPORTED': {
      // node references target.gid (counterexample) which isn't exported
      const targetGid = String(e.counterexample ?? '');
      const t = app.nodes.get(targetGid);
      if (!t) return null;
      return {
        action: `exported "${t.name}" from ${t.domain}`,
        edit: { edit: 'manifest', domain: t.domain, key: 'exports', name: t.name },
        graph: () => writeDomainManifest(root, t.domain, { exports: [t.name] }),
      };
    }
    case 'E_NOT_IMPORTED': {
      // source domain must import target domain; message names it
      const m = /references (\S+) but does not import/.exec(e.message);
      const targetDom = m?.[1];
      if (!node || !targetDom) return null;
      return {
        action: `added import "${targetDom}" to ${node.domain}`,
        edit: { edit: 'manifest', domain: node.domain, key: 'imports', name: targetDom },
        graph: () => writeDomainManifest(root, node.domain, { imports: [targetDom] }),
      };
    }
    case 'E_FIELD_TYPE': {
      // bare/unknown field type that names an existing entity -> rewrite to ref:
      if (!node || node.kind !== 'entity') return null;
      const spec = node.spec as EntitySpec;
      const ce = String(e.counterexample ?? '');
      const bare = ce.startsWith('ref:') ? ce.slice(4) : ce;
      let target: Node | null = null;
      try { target = resolveRef(app, node.domain, bare); } catch { /* unknown or ambiguous: not repairable */ }
      if (!target || target.kind !== 'entity') return null;
      const to = `ref:${target.gid}`;
      const fields = spec.fields.map(f => String(f.type) === ce || String(f.type) === bare ? { ...f, type: to } : f);
      return {
        action: `rewrote field type to ${to}`,
        edit: { edit: 'fieldType', domain: node.domain, entity: node.name, from: [ce, bare], to },
        graph: () => { mutate(root, loadApp(root), [{ op: 'update', kind: 'entity', domain: node.domain, name: node.name, spec: { ...spec, fields } }]); },
      };
    }
    case 'E_ACTION_MODE': {
      // multiple modes declared: compute is the most specific declarative
      // mode, then handler, then crud op — drop the weaker modes. Matches
      // runtime dispatch precedence in engine.callAction.
      if (!node || node.kind !== 'action') return null;
      const spec = node.spec as ActionSpec;
      const declared = [spec.compute, spec.handler, spec.op].filter(x => x !== undefined && x !== null).length;
      if (declared <= 1) return null;
      const next = { ...spec };
      const drop: ('op' | 'handler')[] = spec.compute ? ['op', 'handler'] : ['op'];
      for (const k of drop) delete next[k];
      return {
        action: `dropped extra mode(s), kept ${spec.compute ? 'compute' : 'handler'}`,
        edit: { edit: 'dropModes', domain: node.domain, action: node.name, drop },
        graph: () => { mutate(root, loadApp(root), [{ op: 'update', kind: 'action', domain: node.domain, name: node.name, spec: next }]); },
      };
    }
    default:
      return null;
  }
}

// ---- duplicate names ----
// Era rejects a source that uses one name for two kinds, so there is no graph
// node to repair: the fix is a rename in the source. Entities and actions keep
// their names because policies, routes and screens point at them.
const RENAME_SUFFIX: [Kind, string][] = [['loop', 'Loop'], ['accept', 'Accept'], ['policy', 'Policy'], ['handler', 'Impl'], ['screen', 'Screen']];

function repairDupName(root: string, gid: string, ops: Op[], graph: AppGraph): { action: string; files: string[] } | null {
  const dot = gid.indexOf('.');
  const domain = gid.slice(0, dot), name = gid.slice(dot + 1);
  const inSource = ops.filter(o => o.domain === domain && o.op !== 'delete');
  const kinds = new Set(inSource.filter(o => o.name === name).map(o => o.kind));
  if (kinds.size < 2) return null; // clashes with a node no source defines
  const pick = RENAME_SUFFIX.find(([k]) => kinds.has(k));
  if (!pick) return null; // entity + action: refs to the name are ambiguous
  const [kind, suffix] = pick;
  const taken = (n: string) => inSource.some(o => o.name === n) || graph.nodes.has(`${domain}.${n}`);
  let to = name + suffix;
  for (let i = 2; taken(to); i++) to = `${name}${suffix}${i}`;
  const files = editSources(root, { edit: 'rename', domain, kind, from: name, to });
  return files.length ? { action: `renamed ${kind} "${name}" to "${to}"`, files } : null;
}

// ---- replay ----
interface Replay { app: AppGraph; ops: Op[]; failed?: { path: string; error: GraphError } }

// Re-apply every source, in order, onto a throwaway copy of the graph.
function replaySources(root: string, tmp: string): Replay {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  if (existsSync(join(root, 'domains'))) cpSync(join(root, 'domains'), join(tmp, 'domains'), { recursive: true });
  const all: Op[] = [];
  let failed: Replay['failed'];
  for (const s of listSources(root)) {
    try {
      const app = loadApp(tmp);
      const ops = parseSource(readFileSync(sourcePath(root, s.path), 'utf8'), app, s);
      all.push(...ops);
      // a delete that already ran has nothing left to remove
      const live = new Set(app.nodes.keys());
      const runnable = ops.filter(o => {
        const gid = `${o.domain}.${o.name}`;
        if (o.op !== 'delete') { live.add(gid); return true; }
        return live.delete(gid);
      });
      applyOps(tmp, runnable, { check: false });
    } catch (e) {
      const error = e instanceof GraphError ? e : new GraphError('E_SOURCE', (e as Error).message);
      failed ??= { path: s.path, error };
    }
  }
  const app = loadApp(tmp);
  app.root = root; // handler files live in the real app
  return { app, ops: all, failed };
}

// fix --apply: iterate check -> repair -> recheck until clean or no progress,
// writing every repair to the graph and to the source it was built from.
export function fixApply(root: string, maxRounds = 10): FixResult {
  const applied: FixResult['applied'] = [];
  const sources = new Set<string>();
  const warnings: string[] = [];
  const remaining: CheckError[] = [];
  const tmp = mkdtempSync(join(tmpdir(), 'era-fix-'));
  const editSource = (edit: SourceEdit) => {
    const files = editSources(root, edit);
    for (const f of files) sources.add(f);
    return files.length > 0;
  };
  try {
    // 1. duplicate names block the whole source, so they come first
    let replay = replaySources(root, tmp);
    for (let i = 0; i < 100 && replay.failed?.error.code === 'E_DUP_NAME'; i++) {
      const gid = String(replay.failed.error.gid);
      const r = repairDupName(root, gid, replay.ops, loadApp(root));
      if (!r) break;
      for (const f of r.files) sources.add(f);
      applied.push({ code: 'E_DUP_NAME', node: gid, action: r.action });
      replay = replaySources(root, tmp);
    }
    // the rejected source never reached the graph; it can now
    for (const s of listSources(root)) {
      if (replay.failed || (s.hash !== null && !sources.has(s.path))) continue;
      const p = sourcePath(root, s.path);
      try {
        applySource(root, readFileSync(p, 'utf8'), { format: s.format, domain: s.domain, check: false, file: p });
      } catch (e) {
        if (!(e instanceof GraphError)) throw e;
        remaining.push({ code: e.code, node: e.gid ?? s.path, message: `${s.path} cannot be applied: ${e.message}`, repair: e.repair });
      }
    }

    // 2. graph errors
    let app = loadApp(root);
    let { errors } = checkApp(app, root);
    for (let round = 0; round < maxRounds && errors.length; round++) {
      let progress = false;
      for (const e of errors) {
        const r = planRepair(root, app, e);
        if (!r) continue;
        r.graph();
        editSource(r.edit);
        applied.push({ code: e.code, node: e.node, action: r.action }); progress = true;
      }
      if (!progress) break;
      app = loadApp(root);
      errors = checkApp(app, root).errors;
    }
    remaining.push(...errors);

    // 3. errors only the source still has, e.g. from a repair made before
    // repairs were written back
    for (let round = 0; round < maxRounds; round++) {
      replay = replaySources(root, tmp);
      if (replay.failed) break;
      let progress = false;
      for (const e of checkApp(replay.app, root).errors) {
        const r = planRepair(tmp, replay.app, e);
        if (!r || !editSource(r.edit)) continue;
        applied.push({ code: e.code, node: e.node, action: `${r.action} (source only)` }); progress = true;
      }
      if (!progress) break;
    }
    if (replay.failed) {
      const { path, error } = replay.failed;
      const never = listSources(root).some(s => s.path === path && (s.hash === null || !app.nodes.size));
      if (never) remaining.push({ code: error.code, node: error.gid ?? path, message: `${path} cannot be applied: ${error.message}`, repair: error.repair });
      else warnings.push(`${path} no longer applies: ${error.code} ${error.message}`);
    } else {
      const known = new Set(remaining.map(e => `${e.code}|${e.node}|${e.message}`));
      for (const e of checkApp(replay.app, root).errors)
        if (!known.has(`${e.code}|${e.node}|${e.message}`)) warnings.push(`re-applying the source brings back ${errPacket(e)}`);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return { applied, remaining, packets: remaining.map(errPacket), sources: [...sources], warnings };
}

function errPacket(e: CheckError): string {
  const parts = [`${e.code} ${e.node}: ${e.message}`];
  if (e.counterexample !== undefined) parts.push(`ce=${JSON.stringify(e.counterexample)}`);
  if (e.repair) parts.push(`fix: ${e.repair}`);
  let text = parts.join(' | ');
  if (countTokens(text) > 140) text = `${e.code} ${e.node}: ${e.message.slice(0, 80)} | fix: ${e.repair ?? 'inspect node'}`;
  return text;
}

