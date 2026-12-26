// MCP tool surface, shared by two transports:
//   - stdio (`era mcp`): coding-agent tools for reading/editing the graph
//     plus action-invocation tools for the app's declared actions.
//   - HTTP POST /mcp on the served app: end-user agents get action tools only.
// Hand-rolled JSON-RPC 2.0 + MCP lifecycle; zero dependencies.
import type { AppGraph } from './graph/types.ts';
import { loadApp } from './graph/store.ts';
import { resolveRef } from './graph/refs.ts';
import { l0, l1, l2 } from './graph/manifest.ts';
import type { Engine } from './runtime/engine.ts';
import { callAction, resolveUser } from './runtime/engine.ts';
import { applySource } from './ops.ts';
import { checkApp, packet } from './check/checker.ts';
import { impact } from './check/impact.ts';
import { verifyApp } from './verify.ts';

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

// ---- tool catalog ----
export function graphTools(app: AppGraph): ToolDef[] {
  return [
    { name: 'era_map', description: 'L0 root map: domains, exports/imports, node counts. ~200-400 tokens at any size.', inputSchema: { type: 'object', properties: {} } },
    { name: 'era_domain', description: 'L1 domain manifest: every node in one domain.', inputSchema: { type: 'object', properties: { domain: { type: 'string' } }, required: ['domain'] } },
    { name: 'era_context', description: 'L2 1-hop dependency closure for a target with hard token budget and optional --since revision delta.', inputSchema: { type: 'object', properties: { target: { type: 'string' }, budget: { type: 'number' }, since: { type: 'number' } }, required: ['target'] } },
    { name: 'era_apply', description: 'Apply compact slice ops or a JSON Patch to the domain graph, then run era check.', inputSchema: { type: 'object', properties: { source: { type: 'string' }, format: { type: 'string', enum: ['slice', 'jsonpatch'] }, domain: { type: 'string' } }, required: ['source'] } },
    { name: 'era_check', description: 'Run the incremental checker; returns <150-token failure packets.', inputSchema: { type: 'object', properties: { since: { type: 'number' } } } },
    { name: 'era_impact', description: 'Blast radius: reverse dependency closure for changed nodes.', inputSchema: { type: 'object', properties: { refs: { type: 'array', items: { type: 'string' } } }, required: ['refs'] } },
    { name: 'era_verify', description: 'Headless proof receipts over acceptance criteria (seeded sqlite, frozen clock, no browser).', inputSchema: { type: 'object', properties: { since: { type: 'number' } } } },
  ];
}

export function actionTools(app: AppGraph): ToolDef[] {
  const tools: ToolDef[] = [];
  for (const n of app.nodes.values()) {
    if (n.kind !== 'action') continue;
    const spec = n.spec as { route?: string; op?: string; entity?: string; input?: Record<string, string>; compute?: unknown };
    const props: Record<string, unknown> = {};
    const required: string[] = [];
    // CRUD actions expose the entity's fields as inputs
    if (spec.entity || spec.op) {
      try {
        const ent = resolveRef(app, n.domain, spec.entity ?? '');
        if (ent?.kind === 'entity') {
          for (const f of (ent.spec as { fields?: { name: string; type: string; required?: boolean }[] }).fields ?? []) {
            props[f.name] = { type: f.type === 'int' || f.type === 'float' || f.type === 'bool' ? 'number' : 'string', description: `entity field ${f.name}` };
            if (f.required) required.push(f.name);
          }
        }
      } catch { /* checker reports */ }
    }
    for (const [k, t] of Object.entries(spec.input ?? {})) {
      props[k] = { type: t === 'int' || t === 'float' || t === 'bool' ? 'number' : 'string' };
      required.push(k);
    }
    props.id = { type: 'number', description: 'row id for get/update/delete' };
    tools.push({
      name: actionToolName(n),
      description: `Era action ${n.gid}${spec.op ? ` (crud ${spec.op})` : spec.compute ? ' (compute)' : ''}`,
      inputSchema: { type: 'object', properties: props, required: [...new Set(required)] },
    });
  }
  return tools;
}

// Tool names are derived from gids deterministically so tools/call can map
// back unambiguously even when domain or node names contain underscores.
export function actionToolName(n: { domain: string; name: string }): string {
  return `act_${n.domain}_${n.name}`.replace(/[^A-Za-z0-9_-]/g, '_');
}

export function actionGidForTool(app: AppGraph, tool: string): string | null {
  for (const n of app.nodes.values()) {
    if (n.kind === 'action' && actionToolName(n) === tool) return n.gid;
  }
  return null;
}

// ---- dispatch ----
export async function handleMcp(root: string, engine: Engine | null, msg: { id?: unknown; method?: string; params?: Record<string, unknown> }, opts: { graphTools?: boolean } = {}): Promise<unknown | null> {
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    return ok(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'era', version: '0.1.0' } });
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'ping') return ok(id, {});
  if (method === 'tools/list') {
    const app = engine?.app ?? loadApp(root);
    const tools = [...actionTools(app), ...(opts.graphTools ? graphTools(app) : [])];
    return ok(id, { tools });
  }
  if (method === 'tools/call') {
    const name = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const app = engine?.app ?? loadApp(root);
    if (name.startsWith('act_')) {
      if (!engine) return err(id, -32602, 'action tools require a running engine (serve context)');
      const gid = actionGidForTool(app, name);
      if (!gid) return err(id, -32602, `unknown action tool "${name}"`);
      const user = resolveUser(engine, args._user ?? args.as);
      const clean = { ...args }; delete clean._user; delete clean.as;
      const r = await callAction(engine, gid, clean, { user });
      return ok(id, { content: [{ type: 'text', text: JSON.stringify(r.body) }], structuredContent: r.body, isError: r.status >= 400 });
    }
    if (!opts.graphTools) return err(id, -32601, `unknown tool "${name}"`);
    switch (name) {
      case 'era_map': return ok(id, { content: [{ type: 'text', text: l0(app).text }] });
      case 'era_domain': {
        const v = l1(app, String(params.domain ?? ''));
        return ok(id, { content: [{ type: 'text', text: v.text }] });
      }
      case 'era_context': {
        const v = l2(app, String(params.target ?? ''), Number(params.budget ?? 2000), params.since as number | undefined);
        return ok(id, { content: [{ type: 'text', text: v.text }], structuredContent: { tokens: v.tokens, cursor: v.cursor } });
      }
      case 'era_apply': {
        const r = applySource(root, String(params.source ?? ''), { format: params.format as 'slice' | 'jsonpatch' | undefined, domain: params.domain as string | undefined });
        return ok(id, { content: [{ type: 'text', text: JSON.stringify({ ops: r.ops, errors: r.errors }) }] });
      }
      case 'era_check': {
        const { errors, checked } = checkApp(app, root, params.since as number | undefined);
        return ok(id, { content: [{ type: 'text', text: errors.length ? errors.map(packet).join('\n') : `ok checked:${checked}` }], structuredContent: { errors, checked } });
      }
      case 'era_impact': {
        const imp = impact(app, (params.refs as string[]) ?? []);
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(imp) }] });
      }
      case 'era_verify': {
        const v = await verifyApp(root, { since: params.since as number | undefined });
        return ok(id, { content: [{ type: 'text', text: JSON.stringify({ passed: v.passed, failed: v.failed, accepts: v.accepts, verifyMs: v.verifyMs }) }] });
      }
      default: return err(id, -32601, `unknown tool "${name}"`);
    }
  }
  return err(id, -32601, `unknown method "${method}"`);
}
