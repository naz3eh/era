// Era domain-graph IR: types, node kinds, and spec shapes.
// One file per node under domains/<domain>/<kind>/<name>.json plus a
// domains/<domain>/domain.json manifest. Names are unique per domain across
// kinds, so a node's global id is always "<domain>.<name>".

export const KINDS = ['entity', 'policy', 'action', 'screen', 'accept', 'handler', 'loop'] as const;
export type Kind = typeof KINDS[number];

export const OPS = ['read', 'create', 'update', 'delete', 'list'] as const;
export type Op = typeof OPS[number];

export const FIELD_TYPES = ['str', 'int', 'float', 'bool', 'date', 'text'] as const;
export type FieldType = typeof FIELD_TYPES[number] | `ref:${string}`;

export interface EntityField { name: string; type: FieldType | string; required?: boolean; }
export interface EntitySpec { fields: EntityField[]; }

export interface PolicySpec {
  target: string;                 // entity or action gid
  who: 'any' | 'auth' | 'owner' | `role:${string}`;
  ops: Op[];
  fields?: string[];              // optional field scope
}

export interface ActionSpec {
  route?: string;                 // HTTP route, e.g. /api/tasks or /tasks/toggle
  method?: 'GET' | 'POST';
  entity?: string;                // gid of entity for declared CRUD
  op?: 'list' | 'get' | 'create' | 'update' | 'delete';
  handler?: string;               // gid of handler node for custom logic
  compute?: ComputeSpec;          // declarative transform (no TS needed)
  policy?: string;                // gid of policy node, or inline who
  input?: Record<string, string>; // declared param types for custom actions
}

export interface ComputeSpec {
  // Declarative row transform over an entity or another action's rows.
  source?: string;                // entity gid or action gid producing rows
  filter?: Record<string, string>; // equality filters on row fields
  aggregate?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string; as: string }[];
  groupBy?: string;
  limit?: number;
}

export interface ScreenBlock {
  type: 'text' | 'list' | 'form' | 'detail';
  // text
  content?: string;
  // list/detail
  action?: string;                // gid of list/get action
  fields?: string[];              // columns shown
  // form
  name?: string;                  // form name (accept steps reference it)
  fields?: { name: string; type?: string; label?: string; required?: boolean }[] | string[];
  submit?: string;                // submit label
}
export interface ScreenSpec { route: string; title?: string; blocks: ScreenBlock[]; }

// Acceptance step IR. The slice-op "ok" syntax compiles to these.
export type AcceptStep =
  | { do: 'call'; action: string; with?: Record<string, unknown>; as?: string }
  | { do: 'user'; user: string | number }                 // set auth context for following steps
  | { do: 'expect'; action: string; input?: Record<string, unknown>; where?: Record<string, unknown>; count?: number; as?: string }
  | { do: 'expect'; view: string; contains?: string; form?: string; fields?: string[]; link?: string }
  | { do: 'expect'; status: number; action?: string };
export interface AcceptSpec { steps: AcceptStep[]; }

export interface HandlerSpec {
  file: string;                   // path relative to app root, e.g. handlers/x.ts
  entry?: string;                 // exported function name, default "handle"
  inputs?: Record<string, string>;
  outputs?: Record<string, string>;
  effects?: ('db.read' | 'db.write' | 'http' | 'clock')[];
}

export interface LoopSpec {
  trigger?: 'manual';
  domain?: string;
  budget?: { tokens?: number; turns?: number };
  stop?: ('all receipts pass' | 'budget hit' | 'same failure x2')[];
  agent?: string;                 // pluggable agent command template
}

export type Spec =
  | EntitySpec | PolicySpec | ActionSpec | ScreenSpec
  | AcceptSpec | HandlerSpec | LoopSpec;

export interface DomainManifest {
  name: string;
  purpose?: string;
  exports: string[];              // node names exported to other domains
  imports: string[];              // domain names this domain may reference
}

export interface Node {
  gid: string;                    // "<domain>.<name>"
  domain: string;
  kind: Kind;
  name: string;
  rev: number;
  spec: Spec;
}

export interface AppGraph {
  root: string;
  domains: Map<string, DomainManifest>;
  nodes: Map<string, Node>;
  byName?: Map<string, Node[]>;    // bare-name index for O(1) ref fallback
  rev: number;                    // global revision counter
}

export function gidOf(domain: string, name: string): string {
  return `${domain}.${name}`;
}
