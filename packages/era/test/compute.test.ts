import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySource } from '../src/ops.ts';
import { loadApp } from '../src/graph/store.ts';
import { checkApp } from '../src/check/checker.ts';
import { fixApply } from '../src/check/repair.ts';
import { openEngine, callAction } from '../src/runtime/engine.ts';

function tmpApp(): string {
  return mkdtempSync(join(tmpdir(), 'era-test-'));
}

// Dashboard-style compute: totals aggregate + grouped slots count, both
// served in the {rows, count} envelope, with input-driven equality filters.
test('compute actions return {rows,count} with groupBy/aggregate and input filters', async () => {
  const root = tmpApp();
  try {
    const r = applySource(root, `
domain shop exports=sale,totals,byRegion
entity sale item:str! qty:int=1 amount:float=0 region:str | any
action list op=list entity=sale route=/api/sales method=GET
action create op=create entity=sale route=/api/sales method=POST
action totals compute={"source":"sale","aggregate":[{"fn":"sum","field":"amount","as":"revenue"},{"fn":"count","as":"orders"},{"fn":"sum","field":"qty","as":"units"}]} route=/api/totals method=GET policy=any
action byRegion compute={"source":"sale","groupBy":"region","aggregate":[{"fn":"sum","field":"amount","as":"revenue"},{"fn":"count","as":"orders"}]} route=/api/byRegion method=GET policy=any
`, { check: false });
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    const engine = openEngine(root, { dbPath: ':memory:' });
    try {
      for (const [item, qty, amount, region] of [
        ['Widget', 2, 19.98, 'west'], ['Gadget', 1, 49, 'east'], ['Widget', 3, 29.97, 'west'],
      ] as const) {
        const c = await callAction(engine, 'shop.create', { item, qty, amount, region });
        assert.equal(c.status, 201, JSON.stringify(c.body));
      }
      const totals = await callAction(engine, 'shop.totals', {});
      assert.equal(totals.status, 200);
      const tbody = totals.body as { rows: Record<string, unknown>[]; count: number };
      assert.equal(tbody.count, 1);
      assert.equal(tbody.rows.length, 1);
      assert.ok(Math.abs(Number(tbody.rows[0].revenue) - 98.95) < 1e-6, JSON.stringify(tbody.rows[0]));
      assert.equal(tbody.rows[0].orders, 3);
      assert.equal(tbody.rows[0].units, 6);
      // grouped rows carry the group key + aggregates
      const byRegion = await callAction(engine, 'shop.byRegion', {});
      const bbody = byRegion.body as { rows: Record<string, unknown>[]; count: number };
      assert.equal(bbody.count, 2);
      const west = bbody.rows.find(x => x.region === 'west')!;
      assert.ok(Math.abs(Number(west.revenue) - 49.95) < 1e-6);
      assert.equal(west.orders, 2);
      // input keys merge as equality filters before grouping (slots pattern)
      const filtered = await callAction(engine, 'shop.byRegion', { region: 'west' });
      const fbody = filtered.body as { rows: Record<string, unknown>[]; count: number };
      assert.equal(fbody.count, 1);
      assert.equal(fbody.rows[0].region, 'west');
    } finally { engine.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// crud-auth pattern: only role:admin may delete; owner/user/anon denied.
test('role:admin policy gates delete end-to-end', async () => {
  const root = tmpApp();
  try {
    const r = applySource(root, `
domain users exports=user
entity user email:str! pass:str! role:str=user | any
domain posts imports=users
entity post title:str! owner:user | owner
action create op=create entity=post route=/api/posts method=POST policy=auth
action delete op=delete entity=post route=/api/posts/delete method=POST policy=role:admin
`, { check: true });
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    const engine = openEngine(root, { dbPath: ':memory:' });
    try {
      const created = await callAction(engine, 'posts.create', { title: 'x' }, { user: { id: 1, role: 'user', entity: 'users.user' } });
      assert.equal(created.status, 201);
      const id = (created.body as { id: number }).id;
      // anon denied
      const anon = await callAction(engine, 'posts.delete', { id });
      assert.equal(anon.status, 403);
      // non-admin user denied even when owner
      const user = await callAction(engine, 'posts.delete', { id }, { user: { id: 1, role: 'user', entity: 'users.user' } });
      assert.equal(user.status, 403);
      // admin allowed
      const admin = await callAction(engine, 'posts.delete', { id }, { user: { id: 2, role: 'admin', entity: 'users.user' } });
      assert.equal(admin.status, 200);
      assert.equal((admin.body as { deleted: number }).deleted, 1);
    } finally { engine.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Agents naturally write op=list alongside compute= (they think of compute
// as a list implementation). `era fix --apply` must converge that class
// mechanically: drop the redundant op, keep compute, and the action then
// actually serves computed rows.
test('era fix --apply resolves op+compute multi-mode actions end-to-end', async () => {
  const root = tmpApp();
  try {
    applySource(root, `
domain sales exports=sale
entity sale item:str! qty:int! amount:float! region:str! | any
action create op=create entity=sale route=/api/sales method=POST policy=any
domain analytics imports=sales exports=totals
action totals op=get route=/api/totals method=GET policy=any compute={"source":"sales.sale","aggregate":[{"fn":"sum","field":"amount","as":"revenue"},{"fn":"count","as":"orders"}]}
`, { check: false });
    const before = checkApp(loadApp(root), root).errors;
    assert.ok(before.some(e => e.code === 'E_ACTION_MODE'), JSON.stringify(before));
    const fix = fixApply(root);
    assert.ok(fix.applied.some(a => a.code === 'E_ACTION_MODE'), JSON.stringify(fix.applied));
    const after = checkApp(loadApp(root), root).errors;
    assert.ok(!after.some(e => e.code === 'E_ACTION_MODE' || e.code === 'E_ACTION_ENTITY'), JSON.stringify(after));
    // runtime serves the computed rows even without re-checking
    const engine = openEngine(root, { dbPath: ':memory:' });
    try {
      const c = await callAction(engine, 'sales.create', { item: 'Widget', qty: 2, amount: 10, region: 'west' });
      assert.equal(c.status, 201);
      const t = await callAction(engine, 'analytics.totals', {});
      assert.equal(t.status, 200, JSON.stringify(t.body));
      const body = t.body as { rows: Record<string, unknown>[] };
      assert.equal(body.rows[0].revenue, 10);
      assert.equal(body.rows[0].orders, 1);
    } finally { engine.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The documented workflow: apply spec with boundary errors, `era fix --apply`
// clears them mechanically, check comes back clean.
test('era fix --apply auto-repairs export/import/type errors to clean check', () => {
  const root = tmpApp();
  try {
    applySource(root, `
domain users exports=user
entity user email:str! pass:str!
domain tasks
entity task title:str! owner:user
accept t: call tasks.nope
`, { check: false });
    const before = checkApp(loadApp(root), root).errors;
    assert.ok(before.some(e => e.code === 'E_NOT_EXPORTED' || e.code === 'E_NOT_IMPORTED'), JSON.stringify(before));
    const fix = fixApply(root);
    assert.ok(fix.applied.length > 0);
    const after = checkApp(loadApp(root), root).errors;
    assert.ok(!after.some(e => e.code === 'E_NOT_EXPORTED' || e.code === 'E_NOT_IMPORTED' || e.code === 'E_FIELD_TYPE'), JSON.stringify(after));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
