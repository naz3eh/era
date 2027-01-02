import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySource } from '../src/ops.ts';
import { checkApp } from '../src/check/checker.ts';
import { loadApp } from '../src/graph/store.ts';
import { callAction, openEngine, type Engine, type UserCtx } from '../src/runtime/engine.ts';
import { serveApp } from '../src/runtime/server.ts';
import { verifyApp } from '../src/verify.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

async function withApp(src: string, fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'era-fix-'));
  try {
    applySource(root, src, { check: false });
    await fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
async function withEngine(src: string, fn: (e: Engine) => Promise<void>): Promise<void> {
  await withApp(src, async root => {
    const e = openEngine(root, { dbPath: ':memory:' });
    try { await fn(e); } finally { e.close(); }
  });
}
const codes = (root: string) => checkApp(loadApp(root), root).errors.map(e => `${e.code} ${e.node}`);
const as = (id: number, role = 'user'): { user: UserCtx } => ({ user: { id, role, entity: 'app.user' } });
const rows = (r: { body: unknown }) => (r.body as { rows: Record<string, unknown>[] }).rows;

const DOCS = `domain app
entity user email:str! role:str=user
entity doc title:str! owner:user | owner
action signup op=create entity=user route=/signup method=POST policy=any
action create op=create entity=doc route=/docs method=POST
action list op=list entity=doc route=/docs method=GET
action get op=get entity=doc route=/docs/:id method=GET
`;
const ADMIN = 'policy doc_admin on doc who=role:admin ops=read,list\n';

async function seed(e: Engine) {
  for (const email of ['a@x.com', 'b@x.com', 'root@x.com']) await callAction(e, 'app.signup', { email, role: email === 'root@x.com' ? 'admin' : 'user' });
  await callAction(e, 'app.create', { title: 'A' }, as(1));
  await callAction(e, 'app.create', { title: 'B' }, as(2));
}

// ---- owner policy leak ----
for (const [order, src] of [['owner first', DOCS + ADMIN], ['admin first', DOCS.replace(' | owner', '') + ADMIN + 'policy doc_own on doc who=owner ops=read,list,create\n']]) {
  test(`owner plus role:admin: owners see their rows, admins see all (${order})`, () => withEngine(src, async e => {
    await seed(e);
    assert.deepEqual(rows(await callAction(e, 'app.list', {}, as(1))).map(r => r.title), ['A']);
    assert.deepEqual(rows(await callAction(e, 'app.list', {}, as(2))).map(r => r.title), ['B']);
    assert.deepEqual(rows(await callAction(e, 'app.list', {}, as(3, 'admin'))).map(r => r.title), ['A', 'B']);
    assert.equal((await callAction(e, 'app.list', {}, {})).status, 403);
    assert.equal((await callAction(e, 'app.get', { id: 2 }, as(1))).status, 403);
    assert.equal((await callAction(e, 'app.get', { id: 1 }, as(1))).status, 200);
    assert.equal((await callAction(e, 'app.get', { id: 2 }, as(3, 'admin'))).status, 200);
    // asking for someone else's rows by filter does not help
    assert.equal((await callAction(e, 'app.list', { owner: 2 }, as(1))).status, 403);
    // without an id, get looks only at the caller's rows
    assert.equal(((await callAction(e, 'app.get', {}, as(2))).body as { title: string }).title, 'B');
    // id and another field together
    assert.equal((await callAction(e, 'app.get', { id: 1, title: 'A' }, as(1))).status, 200);
  }));
}

test('owner plus role:admin applies to screens and action-level policies too', () => withApp(`${DOCS}${ADMIN}
screen docs @/mine + list list fields=title
action both op=list entity=doc policy=owner
policy both_admin on both who=role:admin ops=list
`, async root => {
  assert.deepEqual(codes(root), []);
  const { server, engine } = serveApp(root, { port: 0 });
  await once(server, 'listening');
  try {
    await seed(engine);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = await (await fetch(`${url}/mine?as=a@x.com`)).text();
    assert.match(page, /<td>A<\/td>/);
    assert.doesNotMatch(page, /<td>B<\/td>/);
    assert.equal(rows(await callAction(engine, 'app.both', {}, as(1))).length, 1);
    assert.equal(rows(await callAction(engine, 'app.both', {}, as(3, 'admin'))).length, 2);
  } finally { server.closeAllConnections(); server.close(); engine.close(); }
}));

test('a policy node named in policy= is enforced', () => withEngine(`${DOCS}
policy staff on doc who=role:admin ops=delete
action all op=list entity=doc policy=staff
action typo op=list entity=doc policy=nobody
`, async e => {
  await seed(e);
  assert.equal((await callAction(e, 'app.all', {}, as(1))).status, 403);
  assert.equal(rows(await callAction(e, 'app.all', {}, as(3, 'admin'))).length, 2);
  assert.equal((await callAction(e, 'app.typo', {}, as(3, 'admin'))).status, 403);
}));

// ---- check flags what it cannot prove safe ----
const UNSAFE: [string, string, string][] = [
  ['owner next to auth', 'policy p on doc who=auth ops=list', 'app.doc_policy'],
  ['owner next to any', 'policy p on doc who=any ops=read', 'app.doc_policy'],
  ['role next to auth on an action', 'action all op=list entity=doc policy=role:admin\npolicy p on all who=auth ops=list', 'app.all'],
  ['owner on a compute action', 'action n compute={"source":"doc"} policy=owner', 'app.n'],
  ['owner on a handler action', 'handler h file=h.ts\naction n handler=h policy=owner', 'app.n'],
  ['public compute over an owner entity', 'action n compute={"source":"doc"}', 'app.n'],
];
for (const [name, src, node] of UNSAFE) {
  test(`check flags ${name}`, () => withApp(`${DOCS}${src}\n`, root => {
    writeFileSync(join(root, 'h.ts'), 'export function handle() {}\n');
    assert.deepEqual(codes(root), [`E_POLICY_UNSAFE ${node}`]);
  }));
}
test('check accepts policy combinations that are safe', () => withApp(`${DOCS}${ADMIN}
policy p2 on doc who=role:staff ops=list
action all op=list entity=doc policy=role:admin
action feed op=list entity=doc policy=any
action n compute={"source":"doc"} policy=role:admin
action mine compute={"source":"list"} policy=auth
action users compute={"source":"user"}
`, root => assert.deepEqual(codes(root), [])));
test('check --since flags an unsafe policy added later', () => withApp(`${DOCS}action n compute={"source":"user"}\n`, root => {
  assert.deepEqual(codes(root), []);
  const { rev } = loadApp(root);
  applySource(root, 'domain app\npolicy u on user who=role:admin ops=list\n', { check: false });
  assert.deepEqual(checkApp(loadApp(root), root, rev).errors.map(e => `${e.code} ${e.node}`), ['E_POLICY_UNSAFE app.n']);
}));

// ---- forms and required fields, over HTTP ----
const TASKS = `domain app
entity task title:str! qty:int! done:bool=false urgent:bool=true size:int!=1 | any
action create op=create entity=task route=/tasks method=POST
action update op=update entity=task route=/tasks/update method=POST
action list op=list entity=task route=/tasks method=GET
screen home @/ + form newTask action=create fields=title:str!,qty:int!,done:bool,urgent:bool
`;
async function withServer(src: string, fn: (url: string, post: (path: string, body: unknown) => Promise<{ status: number; body: Record<string, unknown> }>) => Promise<void>) {
  await withApp(src, async root => {
    const { server, engine } = serveApp(root, { port: 0 });
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await fn(url, async (path, body) => {
        const r = await fetch(url + path, { method: 'POST', body: body instanceof URLSearchParams ? body : JSON.stringify(body), headers: body instanceof URLSearchParams ? {} : { 'content-type': 'application/json' } });
        return { status: r.status, body: await r.json() as Record<string, unknown> };
      });
    } finally { server.closeAllConnections(); server.close(); engine.close(); }
  });
}
// What a browser sends for the rendered form: every named input in order,
// checkboxes only when ticked (as "on").
function submit(html: string, values: Record<string, string>, ticked: string[]): URLSearchParams {
  const p = new URLSearchParams();
  for (const [, type, name] of html.matchAll(/<input type="(\w+)" name="(\w+)"/g)) {
    if (type === 'checkbox') { if (ticked.includes(name)) p.append(name, 'on'); } else p.append(name, type === 'hidden' ? '' : values[name]);
  }
  return p;
}

test('a ticked checkbox is saved as true and an unticked one as false', () => withServer(TASKS, async (url, post) => {
  const html = await (await fetch(url)).text();
  const a = await post('/tasks', submit(html, { title: 'x', qty: '2' }, ['done']));
  assert.equal(a.status, 201);
  assert.equal(a.body.done, 1);
  assert.equal(a.body.urgent, 0); // defaults to true, but the user unticked it
  const b = await post('/tasks', submit(html, { title: 'y', qty: '2' }, ['urgent']));
  assert.deepEqual([b.body.done, b.body.urgent], [0, 1]);
  for (const [v, want] of [[true, 1], ['true', 1], [1, 1], ['1', 1], [false, 0], ['false', 0], [0, 0], ['0', 0]] as const)
    assert.equal((await post('/tasks', { title: 'z', qty: 1, done: v })).body.done, want, JSON.stringify(v));
}));

test('required fields are enforced with a 400', () => withServer(TASKS, async (url, post) => {
  const r = await post('/tasks', { done: true });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'E_REQUIRED', message: 'app.create: missing or invalid required fields: title, qty', fields: ['title', 'qty'] });
  for (const bad of [{ title: '', qty: 1 }, { title: null, qty: 1 }, { title: '  ', qty: 1 }, { title: 'x', qty: 'lots' }, { title: 'x', qty: '' }])
    assert.equal((await post('/tasks', bad)).status, 400, JSON.stringify(bad));
  const made = await post('/tasks', { title: 'x', qty: 0 }); // zero is a value
  assert.deepEqual([made.status, made.body.size], [201, 1]);
  assert.equal((await post('/tasks/update', { id: 1, title: '' })).status, 400);
  assert.equal((await post('/tasks/update', { id: 1, qty: 3 })).status, 200); // leaving title out is fine
  const list = await (await fetch(`${url}/tasks`)).json() as { rows: { title: string; qty: number }[] };
  assert.deepEqual(list.rows.map(t => [t.title, t.qty]), [['x', 3]]);
}));

// ---- limit ----
test('limit counts only the rows the caller may see', () => withEngine(DOCS, async e => {
  await seed(e);
  for (let i = 0; i < 120; i++) await callAction(e, 'app.create', { title: `A${i}` }, as(1));
  await callAction(e, 'app.create', { title: 'B2' }, as(2));
  assert.deepEqual(rows(await callAction(e, 'app.list', {}, as(2))).map(r => r.title), ['B', 'B2']);
  assert.deepEqual(rows(await callAction(e, 'app.list', { limit: 1 }, as(2))).map(r => r.title), ['B']);
  assert.equal(rows(await callAction(e, 'app.list', {}, as(1))).length, 100);
}));

// ---- compute over an action ----
test('compute can read from a list or compute action, as the same caller', () => withApp(`${DOCS}
action count compute={"source":"list","aggregate":[{"fn":"count","as":"n"}]} policy=auth
action twice compute={"source":"count"} policy=auth
accept counts: call signup email="a@x.com" as a ; call signup email="b@x.com" as b ; user $b ; call create title="B" ; user $a ; call create title="A" ; => count has n=1 ; => twice has n=1
`, async root => {
  assert.deepEqual(codes(root), []);
  assert.equal((await verifyApp(root)).failed, 0);
  const e = openEngine(root, { dbPath: ':memory:' });
  try {
    await seed(e);
    for (let i = 0; i < 150; i++) await callAction(e, 'app.create', { title: `A${i}` }, as(1));
    assert.deepEqual(rows(await callAction(e, 'app.count', {}, as(1))), [{ n: 151 }]); // past the default limit of 100
    assert.deepEqual(rows(await callAction(e, 'app.count', {}, as(2))), [{ n: 1 }]);
  } finally { e.close(); }
}));
test('a compute source policy refusal is passed on', () => withEngine(`${DOCS}action all op=list entity=doc policy=role:admin\naction n compute={"source":"all"}\n`, async e => {
  await seed(e);
  assert.equal((await callAction(e, 'app.n', {}, as(1))).status, 403);
}));
for (const [name, src] of [['a write', '{"source":"create"}'], ['a handler', '{"source":"run"}'], ['itself', '{"source":"n"}'], ['a loop', '{"source":"m"}']]) {
  test(`check rejects compute over ${name}`, () => withApp(`${DOCS}handler h file=h.ts\naction run handler=h policy=any\naction m compute={"source":"n"} policy=any\naction n compute=${src} policy=any\n`, async root => {
    writeFileSync(join(root, 'h.ts'), 'export function handle() {}\n');
    assert.ok(codes(root).includes('E_COMPUTE_SOURCE app.n'), codes(root).join());
    const e = openEngine(root, { dbPath: ':memory:' });
    try { assert.equal(((await callAction(e, 'app.n', {}, as(1))).body as { error: string }).error, 'E_COMPUTE_SOURCE'); } finally { e.close(); }
  }));
}

// ---- era mcp, over stdio like a real client ----
function mcp(root: string, calls: [tool: string, args: Record<string, unknown>][]): { text: string; isError: boolean }[] {
  const input = calls.map(([name, args], id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })).join('\n') + '\n';
  const out = execFileSync(process.execPath, ['--experimental-strip-types', CLI, 'mcp', '--root', root], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  return out.trim().split('\n').map(l => JSON.parse(l)).map((m, i) => {
    assert.equal(m.id, i);
    return { text: m.result.content[0].text, isError: !!m.result.isError };
  });
}

test('era mcp: graph tools use their arguments', () => withApp(DOCS, root => {
  const before = loadApp(root).rev;
  const [domain, ctx, tiny, apply, added, call, check, since, impact, verify] = mcp(root, [
    ['era_domain', { domain: 'app' }],
    ['era_context', { target: 'app.create' }],
    ['era_context', { target: 'app.create', budget: 20 }],
    ['era_apply', { source: 'entity memo text:str! | any\naction addMemo op=create entity=memo\naccept memos: call addMemo text="hi" => status 201', domain: 'app' }],
    ['era_domain', { domain: 'app' }],
    ['act_app_addMemo', { text: 'from mcp' }],
    ['era_check', {}],
    ['era_context', { target: 'app.create', since: before }],
    ['era_impact', { refs: ['app.memo'] }],
    ['era_verify', {}],
  ]);
  assert.match(domain.text, /app\.list \[action\]/);
  assert.match(ctx.text, /app\.doc/);
  assert.ok(tiny.text.length < ctx.text.length);
  assert.match(apply.text, new RegExp(`^applied 4 ops -> rev ${before + 1}$`));
  assert.match(added.text, /app\.addMemo/);
  assert.match(call.text, /"text":"from mcp"/);
  assert.match(check.text, /^ok/);
  assert.match(since.text, /app\.memo/);
  assert.deepEqual(JSON.parse(impact.text).accepts, ['app.memos']);
  assert.match(verify.text, /1\/1 receipts pass/);
  for (const r of [domain, ctx, tiny, apply, added, call, check, since, impact, verify]) assert.equal(r.isError, false, r.text);
  assert.ok(loadApp(root).nodes.has('app.memo'), 'the edit is on disk');
}));

test('era mcp: a tool that changes nothing reports an error', () => withApp(DOCS, root => {
  const before = loadApp(root).rev;
  const bad: [string, Record<string, unknown>][] = [
    ['era_apply', {}],
    ['era_apply', { source: '' }],
    ['era_apply', { source: '# only a comment' }],
    ['era_apply', { src: 'entity memo text:str' }],
    ['era_apply', { source: 'entty memo text:str' }],
    ['era_apply', { source: 'domain app\nscreen list @/x + text "x"' }],
    ['era_apply', { source: 'action bad compute={nope}' }],
    ['era_apply', { source: '[]' }],
    ['era_apply', { source: '[{"op":"remove","path":"/domains/app/domain.json"}]' }],
    ['era_apply', { source: '[{"op":"remove","path":"/domains/app/entity/list"}]' }],
    ['era_apply', { source: '[{"op":"add","path":"/domains/app/entity/memo"}]' }],
    ['era_domain', { domain: 'ghost' }],
    ['era_domain', {}],
    ['era_context', { target: 'app.ghost' }],
    ['era_context', { target: 'app.list', budget: 'big' }],
    ['era_impact', { refs: ['app.ghost'] }],
    ['era_verify', {}], // no acceptance criteria proves nothing
  ];
  for (const [i, r] of mcp(root, bad).entries()) assert.equal(r.isError, true, `${JSON.stringify(bad[i])}: ${r.text}`);
  assert.equal(loadApp(root).rev, before);
}));

test('era mcp: era_apply reports check errors', () => withApp(DOCS, root => {
  const [apply, check] = mcp(root, [['era_apply', { source: 'domain app\naction x op=list entity=ghost' }], ['era_check', {}]]);
  assert.ok(apply.isError && check.isError);
  assert.match(apply.text, /^applied 1 ops[^]*E_REF_MISSING/); // applied, as with the CLI, and says so
  assert.ok(loadApp(root).nodes.has('app.x'));
}));

test('era mcp: a running server sees edits made outside it, including handler code', () => withApp(`domain app
handler h file=h.ts
action hi handler=h
accept hi-works: call hi => status 200
`, async root => {
  const write = (status: number) => writeFileSync(join(root, 'h.ts'), `export function handle() { return { status: ${status}, body: {} }; }\n`);
  write(200);
  const child = spawn(process.execPath, ['--experimental-strip-types', CLI, 'mcp', '--root', root], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const call = async (name: string) => {
    child.stdin.write(JSON.stringify({ id: 1, method: 'tools/call', params: { name, arguments: {} } }) + '\n');
    return JSON.parse((await lines.next()).value).result as { content: { text: string }[]; isError: boolean };
  };
  try {
    assert.equal((await call('era_verify')).isError, false);
    write(500);
    assert.equal((await call('era_verify')).isError, true);
    applySource(root, 'domain app\nentity memo text:str | any\naction memos op=list entity=memo\n');
    assert.match((await call('era_check')).content[0].text, /^ok 6 node/);
    assert.equal((await call('act_app_memos')).isError, false);
  } finally { child.stdin.end(); await once(child, 'exit'); }
}));

test('era mcp: a bad line gets an error and the server keeps going', () => withApp(DOCS, root => {
  mkdirSync(join(root, '.era'), { recursive: true });
  const out = execFileSync(process.execPath, ['--experimental-strip-types', CLI, 'mcp', '--root', root], { input: 'not json\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  const [a, b] = out.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(a.error.code, -32700);
  assert.deepEqual([b.id, b.result], [7, {}]);
}));
