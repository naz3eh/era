// Dual-use HTTP server: server-rendered HTML screens, JSON action endpoints,
// and a POST /mcp endpoint exposing declared actions as MCP tools.
// Zero dependencies: node:http + node:sqlite via the engine.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { openEngine, renderScreen, resolveUser, callAction, type Engine, type CallCtx } from './engine.ts';
import { handleMcp } from '../mcp.ts';
import type { ActionSpec, ScreenSpec } from '../graph/types.ts';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function parseInput(req: IncomingMessage, body: string): Promise<Record<string, unknown>> {
  const ct = req.headers['content-type'] ?? '';
  if (ct.includes('application/json')) {
    try { return JSON.parse(body || '{}') as Record<string, unknown>; } catch { return {}; }
  }
  if (ct.includes('application/x-www-form-urlencoded') || body.includes('=')) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of new URLSearchParams(body)) out[k] = v;
    return out;
  }
  return {};
}

interface Route { method: string; segments: string[]; node: { gid: string; spec: ActionSpec } }

// Caller identity for demo-grade auth: X-User-Email (stack-neutral
// benchmark contract), X-Era-User (era-native), or ?as=<email|id>.
function callerAs(req: IncomingMessage, url: URL): unknown {
  const h = req.headers['x-user-email'] ?? req.headers['x-era-user'];
  return h ?? url.searchParams.get('as');
}

function compileRoutes(engine: Engine): Route[] {
  const routes: Route[] = [];
  for (const n of engine.app.nodes.values()) {
    if (n.kind !== 'action') continue;
    const spec = n.spec as ActionSpec;
    if (!spec.route) continue;
    const method = (spec.method ?? (!spec.op || spec.op === 'list' || spec.op === 'get' || spec.compute ? 'GET' : 'POST')).toUpperCase();
    routes.push({ method, segments: spec.route.split('/').filter(Boolean), node: { gid: n.gid, spec } });
  }
  return routes;
}

function matchRoute(routes: Route[], method: string, path: string): { route: Route; params: Record<string, string> } | null {
  const segs = path.split('/').filter(Boolean);
  for (const r of routes) {
    if (r.method !== method || r.segments.length !== segs.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (r.segments[i].startsWith(':')) params[r.segments[i].slice(1)] = segs[i];
      else if (r.segments[i] !== segs[i]) { ok = false; break; }
    }
    if (ok) return { route: r, params };
  }
  return null;
}

export interface ServeOptions { port: number; host?: string }

export function serveApp(root: string, opts: ServeOptions): { engine: Engine; server: ReturnType<typeof createServer>; port: number } {
  const engine = openEngine(root);
  let routes = compileRoutes(engine);
  const origReload = engine.reload.bind(engine);
  engine.reload = () => { origReload(); routes = compileRoutes(engine); };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    try {
      // MCP endpoint for end-user agents (action tools only)
      if (path === '/mcp' && method === 'POST') {
        const body = await readBody(req);
        let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
        try { msg = JSON.parse(body); } catch { res.writeHead(400).end('{"error":"bad json"}'); return; }
        const reply = await handleMcp(root, engine, msg, { graphTools: false });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply ?? { jsonrpc: '2.0', id: msg.id ?? null, result: {} }));
        return;
      }
      // action routes (JSON)
      const hit = matchRoute(routes, method, path);
      if (hit) {
        const body = await readBody(req);
        // query params feed action input (e.g. GET /api/slots?date=...);
        // body and path params take precedence
        const query: Record<string, unknown> = {};
        for (const [k, v] of url.searchParams) if (k !== 'as') query[k] = v;
        const input = { ...query, ...(await parseInput(req, body)), ...hit.params };
        const as = callerAs(req, url);
        const ctx: CallCtx = { user: resolveUser(engine, as) };
        const r = await callAction(engine, hit.route.node.gid, input, ctx);
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(r.body));
        return;
      }
      // screen routes (SSR HTML)
      if (method === 'GET' || method === 'HEAD') {
        for (const n of engine.app.nodes.values()) {
          if (n.kind !== 'screen') continue;
          if ((n.spec as ScreenSpec).route !== path) continue;
          const as = callerAs(req, url);
          const ctx: CallCtx = { user: resolveUser(engine, as) };
          const { html } = await renderScreen(engine, n, ctx);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(method === 'HEAD' ? undefined : html);
          return;
        }
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'E_NOT_FOUND', path }));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'E_SERVER', message: (e as Error).message }));
    }
  });

  server.listen(opts.port, opts.host ?? '127.0.0.1');
  return { engine, server, port: opts.port };
}
