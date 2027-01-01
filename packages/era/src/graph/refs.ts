// Reference resolution and domain-boundary enforcement.
// Refs: "<domain>.<name>" cross-domain, "<name>" same-domain first then
// unique-global fallback. Cross-domain access requires the target domain to
// export the node and the source domain to import the target domain.
import type { AppGraph, Node } from './types.ts';
import { gidOf, FIELD_TYPES } from './types.ts';
import { GraphError } from './store.ts';

const PRIMITIVE_TYPES = new Set<string>(FIELD_TYPES);
const INLINE_WHO = /^(any|auth|owner|role:[\w-]+)$/;

export function resolveRef(app: AppGraph, fromDomain: string, ref: string): Node | null {
  if (ref.includes('.')) {
    const n = app.nodes.get(ref);
    if (!n) throw new GraphError('E_REF_MISSING', `${fromDomain}: unknown node "${ref}"`, { gid: fromDomain });
    return n;
  }
  const local = app.nodes.get(gidOf(fromDomain, ref));
  if (local) return local;
  const hits = app.byName?.get(ref) ?? [...app.nodes.values()].filter(n => n.name === ref);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1)
    throw new GraphError('E_REF_AMBIGUOUS', `${fromDomain}: "${ref}" matches ${hits.map(h => h.gid).join(', ')}; qualify with domain`, { gid: fromDomain });
  return null;
}

function str(v: unknown): string | null { return typeof v === 'string' ? v : null; }

// Every node reference a spec makes. Shared by the checker and impact
// analyzer so "depends on" has exactly one definition.
export function specRefs(kind: string, spec: Record<string, unknown>): string[] {
  const refs: string[] = [];
  const push = (v: unknown) => { const s = str(v); if (s) refs.push(s); };
  switch (kind) {
    case 'policy': push(spec.target); break;
    case 'action':
      push(spec.entity); push(spec.handler);
      // policy may be an inline who (any|auth|owner|role:x) rather than a node ref
      const pol = str(spec.policy);
      if (pol && !INLINE_WHO.test(pol)) refs.push(pol);
      push((spec.compute as Record<string, unknown> | undefined)?.source);
      break;
    case 'screen':
      for (const b of (spec.blocks as Record<string, unknown>[] | undefined) ?? []) push(b.action);
      break;
    case 'accept':
      for (const s of (spec.steps as Record<string, unknown>[] | undefined) ?? []) {
        push(s.action);
        // view steps reference screens by route; resolved by checker via route lookup
      }
      break;
    case 'handler': break;
    case 'entity':
      for (const f of (spec.fields as Record<string, unknown>[] | undefined) ?? []) {
        const t = str(f.type);
        if (!t) continue;
        if (t.startsWith('ref:')) refs.push(t.slice(4));
        else if (!PRIMITIVE_TYPES.has(t)) refs.push(t); // bare entity type
      }
      break;
  }
  return [...new Set(refs)];
}

// Boundary rule: refs crossing domain boundaries must be exported/imported.
export function checkBoundary(app: AppGraph, from: Node, to: Node): GraphError | null {
  if (from.domain === to.domain) return null;
  const src = app.domains.get(from.domain);
  const dst = app.domains.get(to.domain);
  if (!dst?.exports.includes(to.name))
    return new GraphError('E_NOT_EXPORTED', `${from.gid} references ${to.gid}, but ${to.domain} does not export "${to.name}"`, { gid: from.gid, repair: `add "${to.name}" to domains/${to.domain}/domain.json exports` });
  if (!src?.imports.includes(to.domain))
    return new GraphError('E_NOT_IMPORTED', `${from.gid} references ${to.domain} but does not import it`, { gid: from.gid, repair: `add "${to.domain}" to domains/${from.domain}/domain.json imports` });
  return null;
}
