import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySource } from '../src/ops.ts';
import { loadApp, GraphError } from '../src/graph/store.ts';
import { checkApp } from '../src/check/checker.ts';
import { openEngine, callAction } from '../src/runtime/engine.ts';

function tmpApp(): string {
  return mkdtempSync(join(tmpdir(), 'era-test-'));
}

test('action+handler name collision fails with executable repair', () => {
  const root = tmpApp();
  try {
    assert.throws(() => applySource(root, `
domain users
entity user email:str! pass:str!
action login route=/api/login method=POST handler=login policy=any
handler login file=handlers/login.ts entry=handle
`, { check: false }), (e: unknown) => {
      assert.ok(e instanceof GraphError, `expected GraphError, got ${e}`);
      assert.equal(e.code, 'E_DUP_NAME');
      assert.match(e.message, /collides with the existing action node/);
      assert.match(e.repair ?? '', /loginImpl/);
      return true;
    });
    // nothing persisted: the failed apply is atomic
    assert.equal(loadApp(root).nodes.size, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('distinct handler name applies clean', () => {
  const root = tmpApp();
  try {
    mkdirSync(join(root, 'handlers'), { recursive: true });
    writeFileSync(join(root, 'handlers', 'login.ts'), 'export async function handle() { return { ok: true }; }\n');
    const r = applySource(root, `
domain users
entity user email:str! pass:str!
action login route=/api/login method=POST handler=loginImpl policy=any
handler loginImpl file=handlers/login.ts entry=handle
`, { check: true });
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    const app = loadApp(root);
    assert.ok(app.nodes.has('users.login') && app.nodes.has('users.loginImpl'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('entity field "id" and sanitized column collisions are check errors', () => {
  const root = tmpApp();
  try {
    applySource(root, `
domain app
entity e id:str email:str
entity f foo-bar:str foo_bar:str
`, { check: false });
    const { errors } = checkApp(loadApp(root), root);
    assert.ok(errors.some(e => e.code === 'E_FIELD_NAME' && /reserved/.test(e.message)), JSON.stringify(errors));
    assert.ok(errors.some(e => e.code === 'E_FIELD_DUP' && /foo_bar/.test(e.message)), JSON.stringify(errors));
    // engine refuses to build a schema that would crash sqlite
    assert.throws(() => openEngine(root, { dbPath: ':memory:' }), (e: unknown) => {
      assert.ok(e instanceof GraphError);
      assert.equal(e.code, 'E_FIELD_DUP');
      return true;
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('accept blocks may span multiple lines', () => {
  const root = tmpApp();
  try {
    const r = applySource(root, `
domain app
entity e f:str!
action a route=/x op=list entity=e
accept multi:
  call app.a ;
  => app.a count 0 ;
  => status 200
accept single: call app.a ; => app.a count 0
`, { check: false });
    assert.equal(r.errors.length, 0);
    const app = loadApp(root);
    const accs = [...app.nodes.values()].filter(n => n.kind === 'accept');
    assert.equal(accs.length, 2);
    const multi = accs.find(n => n.name === 'multi')!;
    assert.equal((multi.spec as { steps: unknown[] }).steps.length, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hand-placed duplicate node files fail loudly instead of silent overwrite', () => {
  const root = tmpApp();
  try {
    for (const k of ['action', 'handler']) mkdirSync(join(root, 'domains', 'u', k), { recursive: true });
    writeFileSync(join(root, 'domains', 'u', 'domain.json'), JSON.stringify({ name: 'u', exports: [], imports: [] }));
    writeFileSync(join(root, 'domains', 'u', 'action', 'login.json'), JSON.stringify({ kind: 'action', spec: { route: '/x' } }));
    writeFileSync(join(root, 'domains', 'u', 'handler', 'login.json'), JSON.stringify({ kind: 'handler', spec: { file: 'h.ts' } }));
    assert.throws(() => loadApp(root), (e: unknown) => {
      assert.ok(e instanceof GraphError);
      assert.equal(e.code, 'E_DUP_NAME');
      assert.match(e.message, /domains\/u\/action\/login\.json vs domains\/u\/handler\/login\.json/);
      return true;
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('handlers return typed HTTP statuses: {status,body}, ctx.fail, 500 on throw', async () => {
  const root = tmpApp();
  try {
    mkdirSync(join(root, 'handlers'), { recursive: true });
    writeFileSync(join(root, 'handlers', 'login.ts'), `export async function handle(input, ctx) {
  if (input.email === 'ok@x.com') return { id: 1, email: input.email };
  if (input.bad === 'format') return ctx.fail(400, 'E_BAD_INPUT', 'missing fields');
  return { status: 401, body: { error: 'E_LOGIN_DENIED', message: 'bad credentials' } };
}
export async function explode() { throw new Error('boom'); }
export async function big() { return { id: 42n, nested: { rowid: 7n }, list: [1n, 'x'] }; }
`);
    const r = applySource(root, `
domain auth
entity user email:str! pass:str!
action login route=/api/login method=POST handler=loginImpl policy=any
action kaboom route=/api/kaboom method=POST handler=kaboomH policy=any
action big route=/api/big method=POST handler=bigH policy=any
handler loginImpl file=handlers/login.ts entry=handle
handler kaboomH file=handlers/login.ts entry=explode
handler bigH file=handlers/login.ts entry=big
`, { check: true });
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    const engine = openEngine(root, { dbPath: ':memory:' });
    try {
      const ok = await callAction(engine, 'auth.login', { email: 'ok@x.com' });
      assert.equal(ok.status, 200);
      assert.equal((ok.body as { email: string }).email, 'ok@x.com');
      const bad = await callAction(engine, 'auth.login', { email: 'x@x.com' });
      assert.equal(bad.status, 401);
      assert.equal((bad.body as { error: string }).error, 'E_LOGIN_DENIED');
      const fmt = await callAction(engine, 'auth.login', { bad: 'format' });
      assert.equal(fmt.status, 400);
      assert.equal((fmt.body as { error: string }).error, 'E_BAD_INPUT');
      const threw = await callAction(engine, 'auth.kaboom', {});
      assert.equal(threw.status, 500);
      assert.equal((threw.body as { error: string }).error, 'E_HANDLER');
      assert.match((threw.body as { message: string }).message, /boom/);
      // bigint handler output is normalized so JSON.stringify can't 500
      const big = await callAction(engine, 'auth.big', {});
      assert.equal(big.status, 200);
      assert.deepEqual(big.body, { id: 42, nested: { rowid: 7 }, list: [1, 'x'] });
      assert.doesNotThrow(() => JSON.stringify(big.body));
    } finally { engine.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
