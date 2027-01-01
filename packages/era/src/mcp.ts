// MCP tool surface, shared by two transports:
//   - stdio (`era mcp`): coding-agent tools for reading/editing the graph
//     plus action-invocation tools for the app's declared actions. The graph
//     is read from disk on every call, so edits made elsewhere show up.
//   - HTTP POST /mcp on the served app: end-user agents get action tools only.
// Hand-rolled JSON-RPC 2.0 + MCP lifecycle; zero dependencies.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AppGraph } from './graph/types.ts';
import { GraphError, loadApp, readStateRev } from './graph/store.ts';
import { resolveRef } from './graph/refs.ts';
import { l0, l1, l2 } from './graph/manifest.ts';
import type { Engine } from './runtime/engine.ts';
import { callAction, ensureSchema, resolveUser } from './runtime/engine.ts';
import { applySource } from './ops.ts';
import { checkApp, packet } from './check/checker.ts';
import { impact } from './check/impact.ts';

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

// ---- tool catalog ----
export function graphTools(): ToolDef[] {
  return [
    { name: 'era_map', description: 'L0 root map: domains, exports/imports, node counts. ~200-400 tokens at any size.', inputSchema: { type: 'object', properties: {} } },
    { name: 'era_domain', description: 'L1 domain manifest: every node in one domain.', inputSchema: { type: 'object', properties: { domain: { type: 'string' } }, required: ['domain'] } },
    { name: 'era_context', description: 'L2 1-hop dependency closure for a target with hard token budget and optional --since revision delta.', inputSchema: { type: 'object', properties: { target: { type: 'string' }, budget: { type: 'number' }, since: { type: 'number' } }, required: ['target'] } },
    { name: 'era_apply', description: 'Apply compact slice ops or a JSON Patch to the domain graph, then check it. Nothing is written if the source cannot be parsed. Does not edit app.era.', inputSchema: { type: 'object', properties: { source: { type: 'string' }, format: { type: 'string', enum: ['slice', 'jsonpatch'] }, domain: { type: 'string' } }, required: ['source'] } },
    { name: 'era_check', description: 'Run the incremental checker; returns <150-token failure packets.', inputSchema: { type: 'object', properties: { since: { type: 'number' } } } },
    { name: 'era_impact', description: 'Blast radius: everything that depends on the given nodes.', inputSchema: { type: 'object', properties: { refs: { type: 'array', items: { type: 'string' } } }, required: ['refs'] } },
    { name: 'era_verify', description: 'Headless proof receipts over acceptance criteria (in-memory sqlite, frozen clock, no browser).', inputSchema: { type: 'object', properties: { since: { type: 'number' } } } },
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
          for (const f of (ent.spec as { fields?: { name: string; type: string; required?: boolean; default?: unknown }[] }).fields ?? []) {
            props[f.name] = { type: f.type === 'int' || f.type === 'float' || f.type === 'bool' ? 'number' : 'string', description: `entity field ${f.name}` };
            if (spec.op === 'create' && f.required && f.default === undefined) required.push(f.name);
          }
        }
      } catch { /* checker reports */ }
    }
    for (const [k, t] of Object.entries(spec.input ?? {})) {
      props[k] = { type: t === 'int' || t === 'float' || t === 'bool' ? 'number' : 'string' };
      required.push(k);
    }
    props.id = { type: 'number', description: 'row id for get/update/delete' };
    if (spec.op === 'update' || spec.op === 'delete') required.push('id');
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

// ---- graph tools ----
const text = (t: string, isError = false, structuredContent?: unknown) => ({ content: [{ type: 'text', text: t }], isError, structuredContent });

// A misspelled or missing argument must fail, not fall back to a default.
function argsError(tool: ToolDef, args: Record<string, unknown>): string | null {
  const { properties, required = [] } = tool.inputSchema as { properties: Record<string, { type: string; enum?: string[] }>; required?: string[] };
  for (const r of required) if (args[r] === undefined) return `missing argument "${r}"`;
  for (const [k, v] of Object.entries(args)) {
    const p = properties[k];
    if (!p) return `unknown argument "${k}"`;
    const good = p.type === 'array' ? Array.isArray(v) && v.every(x => typeof x === 'string') : typeof v === p.type && !Number.isNaN(v);
    if (!good) return `"${k}" must be ${p.type === 'array' ? 'an array of strings' : `a ${p.type}`}`;
    if (p.enum && !p.enum.includes(String(v))) return `"${k}" must be one of ${p.enum.join(', ')}`;
  }
  return null;
}

// A separate process, because this one keeps the first version of every
// handler file it imports and would verify stale code.
function verifyFresh(root: string, since?: number): Promise<{ code: number; out: string }> {
  const argv = [...process.execArgv, fileURLToPath(new URL('./cli.ts', import.meta.url)), 'verify', '--root', root, ...(since === undefined ? [] : ['--since', String(since)])];
  return new Promise(res => execFile(process.execPath, argv, { maxBuffer: 1 << 26 }, (e, stdout, stderr) => res({ code: e ? 1 : 0, out: stdout.trim() || stderr.trim() })));
}

async function callGraphTool(root: string, name: string, args: Record<string, unknown>) {
  const since = args.since as number | undefined;
  switch (name) {
    case 'era_map': return text(l0(loadApp(root)).text);
    case 'era_domain': {
      const v = l1(loadApp(root), args.domain as string);
      return text(v.text, v.text.startsWith('error:'));
    }
    case 'era_context': {
      const v = l2(loadApp(root), args.target as string, (args.budget as number | undefined) ?? 2000, since);
      return text(v.text, v.text.startsWith('error:'), { tokens: v.tokens, cursor: v.cursor });
    }
    case 'era_apply': {
      const before = readStateRev(root);
      const r = applySource(root, args.source as string, { format: args.format as 'slice' | 'jsonpatch' | undefined, domain: args.domain as string | undefined });
      if (!r.ops) return text('nothing applied: source has no edits', true);
      const lines = [`applied ${r.ops} ops -> rev ${r.app.rev}`, ...r.errors.map(e => `${e.code}: ${e.message}`)];
      // like the CLI, edits stay applied when the check finds errors
      return text(lines.join('\n'), r.errors.length > 0, { ops: r.ops, revBefore: before, rev: r.app.rev, errors: r.errors });
    }
    case 'era_check': {
      const { errors, checked } = checkApp(loadApp(root), root, since);
      return text(errors.length ? errors.map(packet).join('\n') : `ok ${checked} node(s) checked`, errors.length > 0, { errors, checked });
    }
    case 'era_impact': {
      const app = loadApp(root), refs = args.refs as string[];
      const unknown = refs.filter(r => !impact(app, [r]).changed.length);
      if (unknown.length) return text(`era_impact: unknown or ambiguous node: ${unknown.join(', ')}`, true);
      const imp = impact(app, refs);
      return text(JSON.stringify(imp), false, imp);
    }
    case 'era_verify': {
      const v = await verifyFresh(root, since);
      return text(v.out, v.code !== 0);
    }
  }
  throw new Error('no such tool');
}

// ---- dispatch ----
// `era mcp` outlives the graph it started with, so catch up after an edit.
function currentApp(root: string, engine: Engine | null, opts: { graphTools?: boolean }): AppGraph {
  if (!engine) return loadApp(root);
  if (opts.graphTools && engine.app.rev !== readStateRev(root)) { engine.reload(); ensureSchema(engine); }
  return engine.app;
}

export async function handleMcp(root: string, engine: Engine | null, msg: { id?: unknown; method?: string; params?: Record<string, unknown> }, opts: { graphTools?: boolean } = {}): Promise<unknown | null> {
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    return ok(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'era', version: '0.1.0' } });
  }
  if (method?.startsWith('notifications/') || method === 'initialized') return null;
  if (method === 'ping') return ok(id, {});
  if (method === 'tools/list') {
    const tools = [...actionTools(currentApp(root, engine, opts)), ...(opts.graphTools ? graphTools() : [])];
    return ok(id, { tools });
  }
  if (method === 'tools/call') {
    const name = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    if (name.startsWith('act_')) {
      const app = currentApp(root, engine, opts);
      if (!engine) return err(id, -32602, 'action tools require a running engine (serve context)');
      const gid = actionGidForTool(app, name);
      if (!gid) return err(id, -32602, `unknown action tool "${name}"`);
      const user = resolveUser(engine, args._user ?? args.as);
      const clean = { ...args }; delete clean._user; delete clean.as;
      const r = await callAction(engine, gid, clean, { user });
      return ok(id, { content: [{ type: 'text', text: JSON.stringify(r.body) }], structuredContent: r.body, isError: r.status >= 400 });
    }
    const tool = opts.graphTools ? graphTools().find(t => t.name === name) : undefined;
    if (!tool) return err(id, -32601, `unknown tool "${name}"`);
    try {
      const bad = argsError(tool, args);
      return ok(id, bad ? text(`${name}: ${bad}`, true) : await callGraphTool(root, name, args));
    } catch (e) {
      if (!(e instanceof GraphError)) return ok(id, text(`${name}: ${(e as Error).message}`, true));
      return ok(id, text(`${e.code}: ${e.message}${e.repair ? ` | fix: ${e.repair}` : ''}`, true));
    }
  }
  return err(id, -32601, `unknown method "${method}"`);
}
