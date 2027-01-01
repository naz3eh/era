// Which policies govern an action. Shared by the runtime and the checker, so
// what `era check` reasons about is exactly what the server enforces.
import type { ActionSpec, AppGraph, Node, Op, PolicySpec } from './types.ts';
import { resolveRef } from './refs.ts';

export const WHO_RE = /^(any|auth|owner|role:[\w-]+)$/;
const CRUD_OP_MAP: Record<string, Op> = { list: 'list', get: 'read', create: 'create', update: 'update', delete: 'delete' };

// gid is the policy node, or the action itself for an inline policy=
export interface PolicyHit { who: string; scope: 'action' | 'entity'; gid: string }

// Handler and compute actions count as reads.
export const crudOf = (spec: ActionSpec): Op => (spec.op && CRUD_OP_MAP[spec.op]) || 'read';

const tryRef = (app: AppGraph, domain: string, ref: string): Node | null => {
  try { return resolveRef(app, domain, ref); } catch { return null; }
};

// Policy nodes by the gid of the entity or action they target.
export function policiesByTarget(app: AppGraph): Map<string, Node[]> {
  const m = new Map<string, Node[]>();
  for (const n of app.nodes.values()) {
    if (n.kind !== 'policy') continue;
    const t = tryRef(app, n.domain, (n.spec as PolicySpec).target);
    if (t) m.set(t.gid, [...(m.get(t.gid) ?? []), n]);
  }
  return m;
}

// Action-scoped policies (inline policy= or policy nodes targeting the
// action) are COMPLETE for that action: when present, entity-targeted
// policies do not apply to it. Otherwise entity policies are the default.
// OR-ing action and entity scopes was a privilege-escalation trap:
// `action delete policy=role:admin` on `entity post | owner` let owners
// delete through the entity grant.
export function policiesFor(app: AppGraph, action: Node, entity: Node | null, byTarget = policiesByTarget(app)): PolicyHit[] {
  const spec = action.spec as ActionSpec;
  const hit = (n: Node, scope: PolicyHit['scope']): PolicyHit => ({ who: (n.spec as PolicySpec).who, scope, gid: n.gid });
  const own: PolicyHit[] = [];
  if (spec.policy) {
    // an inline who, or the name of a policy node; anything else allows nobody
    const ref = WHO_RE.test(spec.policy) ? null : tryRef(app, action.domain, spec.policy);
    own.push(ref?.kind === 'policy' ? hit(ref, 'action') : { who: spec.policy, scope: 'action', gid: action.gid });
  }
  for (const n of byTarget.get(action.gid) ?? []) own.push(hit(n, 'action'));
  if (own.length || !entity) return own;
  return (byTarget.get(entity.gid) ?? [])
    .filter(n => ((n.spec as PolicySpec).ops ?? []).includes(crudOf(spec)))
    .map(n => hit(n, 'entity'));
}
