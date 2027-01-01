import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySource } from '../src/ops.ts';
import { loadApp } from '../src/graph/store.ts';
import { checkApp } from '../src/check/checker.ts';
import { l0, l1, l2 } from '../src/graph/manifest.ts';
import { verifyApp } from '../src/verify.ts';
import { countTokens } from '../src/tokens.ts';
import { openEngine, callAction } from '../src/runtime/engine.ts';
import { handleMcp, actionTools } from '../src/mcp.ts';

export function tmpApp(): string {
  return mkdtempSync(join(tmpdir(), 'era-test-'));
}

export const TODO_SLICE = `
domain auth exports=user,signup
entity user email:str! pass:str! role:str=user | any
action signup op=create entity=user route=/api/signup
domain tasks imports=auth
entity task title:str! done:bool=false owner:user | owner
action list op=list entity=task route=/api/tasks method=GET
action create op=create entity=task route=/api/tasks method=POST
screen tasks @/tasks + list tasks.list fields=title,done + form newTask action=tasks.create fields=title:str!,done:bool=false
ok add-task: call auth.signup email="a@x.com" pass="pw" as u ; user $u ; call tasks.create title="Buy milk" => tasks.list has title="Buy milk" ; view /tasks contains "Buy milk" form newTask fields title,done
`;

export function buildTodo(root: string) {
  const r = applySource(root, TODO_SLICE, { check: true });
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  return r;
}

test('slice ops apply to sharded graph and check clean', () => {
  const root = tmpApp();
  try {
    buildTodo(root);
    const app = loadApp(root);
    assert.equal(app.nodes.size, 9);
    assert.ok(app.domains.has('auth') && app.domains.has('tasks'));
    const { errors } = checkApp(app, root);
    assert.equal(errors.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unexported cross-domain ref is a hard error', () => {
  const root = tmpApp();
  try {
    applySource(root, `domain auth\nentity user email:str!\ndomain tasks\nentity task owner:user title:str!\n`, { check: false });
    const { errors } = checkApp(loadApp(root), root);
    assert.ok(errors.some(e => e.code === 'E_NOT_EXPORTED' || e.code === 'E_NOT_IMPORTED'), JSON.stringify(errors));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('comment prose fields are rejected', () => {
  const root = tmpApp();
  try {
    // mutate() rejects prose at write time (atomic, nothing persisted)
    assert.throws(() => applySource(root, JSON.stringify([{ op: 'add', path: '/domains/app/entity/thing', value: { spec: { fields: [{ name: 'x', type: 'str' }], comment: 'hi' } } }]), { check: false }), /comment prose/);
    // hand-edited node files with prose are flagged by the checker
    mkdirSync(join(root, 'domains', 'app', 'entity'), { recursive: true });
    writeFileSync(join(root, 'domains', 'app', 'domain.json'), JSON.stringify({ name: 'app', exports: [], imports: [] }));
    writeFileSync(join(root, 'domains', 'app', 'entity', 'e.json'), JSON.stringify({ kind: 'entity', spec: { fields: [{ name: 'x', type: 'str' }], note: 'slop' } }));
    const { errors } = checkApp(loadApp(root), root);
    assert.ok(errors.some(e => e.code === 'E_COMMENT_PROSE'), JSON.stringify(errors));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('L0/L1/L2 manifests are tiered and budget-enforced', () => {
  const root = tmpApp();
  try {
    buildTodo(root);
    const app = loadApp(root);
    const m0 = l0(app); const m1 = l1(app, 'tasks');
    assert.ok(m0.tokens < m1.tokens);
    assert.ok(m1.text.includes('tasks.create'));
    const m2 = l2(app, 'tasks.task', 100000);
    assert.ok(m2.text.includes('target:'));
    assert.ok(m2.text.includes('tasks.task'));
    // tiny budget still returns something <= budget or minimal target
    const tiny = l2(app, 'tasks.task', 30);
    assert.ok(tiny.tokens <= 200, `tiny=${tiny.tokens}`);
    // --since delta
    applySource(root, `domain tasks\naction done op=update entity=task route=/api/tasks/done\n`, { check: false });
    const d = l2(app, 'x', 500, 1);
    assert.ok(d.text.includes('delta since:1'));
    assert.ok(d.text.includes('tasks.done'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('verify produces passing receipts for todo app', async () => {
  const root = tmpApp();
  try {
    buildTodo(root);
    const v = await verifyApp(root);
    assert.equal(v.failed, 0);
    assert.equal(v.passed, 1);
    assert.equal(v.receipts[0].accept, 'tasks.add-task');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('engine CRUD + owner policy scoping', async () => {
  const root = tmpApp();
  try {
    buildTodo(root);
    const engine = openEngine(root, { dbPath: ':memory:' });
    const signup = await callAction(engine, 'auth.signup', { email: 'u@x.com', pass: 'p' });
    assert.equal(signup.status, 201);
    const uid = (signup.body as { id: number }).id;
    // anonymous create denied (owner policy, no user)
    const denied = await callAction(engine, 'tasks.create', { title: 'x' });
    assert.equal(denied.status, 403);
    // authed create auto-assigns owner
    const created = await callAction(engine, 'tasks.create', { title: 'mine' }, { user: { id: uid, role: 'user', entity: 'auth.user' } });
    assert.equal(created.status, 201);
    assert.equal((created.body as { owner: number }).owner, uid);
    // list is owner-scoped
    const list = await callAction(engine, 'tasks.list', {}, { user: { id: uid, role: 'user', entity: 'auth.user' } });
    const rows = (list.body as { rows: unknown[] }).rows;
    assert.equal(rows.length, 1);
    engine.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MCP exposes graph + action tools and dispatches calls', async () => {
  const root = tmpApp();
  try {
    buildTodo(root);
    const engine = openEngine(root, { dbPath: ':memory:' });
    const app = loadApp(root);
    const tools = actionTools(app);
    assert.ok(tools.some(t => t.name === 'act_tasks_create'));
    const list = await handleMcp(root, engine, { id: 1, method: 'tools/list', params: {} }, { graphTools: true });
    const names = (list as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name);
    for (const g of ['era_map', 'era_domain', 'era_context', 'era_apply', 'era_check', 'era_impact', 'era_verify'])
      assert.ok(names.includes(g), `missing ${g}`);
    const call = await handleMcp(root, engine, { id: 2, method: 'tools/call', params: { name: 'act_auth_signup', arguments: { email: 'm@x.com', pass: 'p' } } });
    assert.equal((call as { result: { isError: boolean } }).result.isError, false);
    engine.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failure packets stay under token budget', async () => {
  const root = tmpApp();
  try {
    applySource(root, `domain app\nentity e f:str!\naction a route=/x\nscreen s @/s + list a\n`, { check: false });
    const { errors } = checkApp(loadApp(root), root);
    assert.ok(errors.length > 0);
    for (const e of errors) {
      const { packet } = await import('../src/check/checker.ts');
      assert.ok(countTokens(packet(e)) <= 145, packet(e));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
