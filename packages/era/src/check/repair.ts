// Root-cause auto-repair: `era fix --apply` applies routine mechanical
// repairs inside the framework (zero agent tokens). Repairs fix the node
// that produced the error, never suppress the symptom.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTokens } from '../tokens.ts';
import { loadApp, mutate, type AppGraph } from '../graph/store.ts';
import { checkApp, type CheckError } from './checker.ts';
import { resolveRef } from '../graph/refs.ts';
import type { ActionSpec, EntitySpec } from '../graph/types.ts';

export interface FixResult {
  applied: { code: string; node: string; action: string }[];
  remaining: CheckError[];
  packets: string[];
}

function writeDomainManifest(root: string, domain: string, patch: { exports?: string[]; imports?: string[] }) {
  const p = join(root, 'domains', domain, 'domain.json');
  const cur = JSON.parse(readFileSync(p, 'utf8'));
  if (patch.exports) cur.exports = [...new Set([...(cur.exports ?? []), ...patch.exports])];
  if (patch.imports) cur.imports = [...new Set([...(cur.imports ?? []), ...patch.imports])];
  writeFileSync(p, JSON.stringify(cur, null, 2) + '\n');
}

// Attempt one root-cause repair for an error. Returns true if applied.
function tryRepair(root: string, app: AppGraph, e: CheckError): { action: string } | null {
  const node = app.nodes.get(e.node) ?? [...app.nodes.values()].find(n => n.gid === e.node);
  switch (e.code) {
    case 'E_NOT_EXPORTED': {
      // node references target.gid (counterexample) which isn't exported
      const targetGid = String(e.counterexample ?? '');
      const t = app.nodes.get(targetGid);
      if (!t) return null;
      writeDomainManifest(root, t.domain, { exports: [t.name] });
      return { action: `exported "${t.name}" from ${t.domain}` };
    }
    case 'E_NOT_IMPORTED': {
      // source domain must import target domain; message names it
      const m = /references (\S+) but does not import/.exec(e.message);
      const targetDom = m?.[1];
      if (!node || !targetDom) return null;
      writeDomainManifest(root, node.domain, { imports: [targetDom] });
      return { action: `added import "${targetDom}" to ${node.domain}` };
    }
    case 'E_FIELD_TYPE': {
      // bare/unknown field type that names an existing entity -> rewrite to ref:
      if (!node || node.kind !== 'entity') return null;
      const spec = node.spec as EntitySpec;
      const ce = String(e.counterexample ?? '');
      const bare = ce.startsWith('ref:') ? ce.slice(4) : ce;
      const target = resolveRef(app, node.domain, bare);
      if (!target || target.kind !== 'entity') return null;
      const fields = spec.fields.map(f => String(f.type) === ce || String(f.type) === bare ? { ...f, type: `ref:${target.gid}` } : f);
      mutate(root, app, [{ op: 'update', kind: 'entity', domain: node.domain, name: node.name, spec: { ...spec, fields } }]);
      return { action: `rewrote field type to ref:${target.gid}` };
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
      const kept = spec.compute ? 'compute' : 'handler';
      if (spec.compute) { delete next.op; delete next.handler; }
      else { delete next.op; }
      mutate(root, app, [{ op: 'update', kind: 'action', domain: node.domain, name: node.name, spec: next }]);
      return { action: `dropped extra mode(s), kept ${kept}` };
    }
    default:
      return null;
  }
}

// fix --apply: iterate check -> repair -> recheck until clean or no progress.
export function fixApply(root: string, maxRounds = 10): FixResult {
  const applied: FixResult['applied'] = [];
  let app = loadApp(root);
  for (let round = 0; round < maxRounds; round++) {
    const { errors } = checkApp(app, root);
    if (!errors.length) return { applied, remaining: [], packets: [] };
    let progress = false;
    for (const e of errors) {
      const r = tryRepair(root, app, e);
      if (r) { applied.push({ code: e.code, node: e.node, action: r.action }); progress = true; }
    }
    if (!progress) {
      return { applied, remaining: errors, packets: errors.map(errPacket) };
    }
    app = loadApp(root);
  }
  const { errors } = checkApp(app, root);
  return { applied, remaining: errors, packets: errors.map(errPacket) };
}

function errPacket(e: CheckError): string {
  const parts = [`${e.code} ${e.node}: ${e.message}`];
  if (e.counterexample !== undefined) parts.push(`ce=${JSON.stringify(e.counterexample)}`);
  if (e.repair) parts.push(`fix: ${e.repair}`);
  let text = parts.join(' | ');
  if (countTokens(text) > 140) text = `${e.code} ${e.node}: ${e.message.slice(0, 80)} | fix: ${e.repair ?? 'inspect node'}`;
  return text;
}

