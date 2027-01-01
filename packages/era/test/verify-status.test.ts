import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySource } from '../src/ops.ts';
import { verifyApp } from '../src/verify.ts';

const APP = `
domain users exports=user,signup
entity user email:str! pass:str! | any
action signup op=create entity=user route=/api/signup method=POST
domain tasks imports=users exports=task,list,create
entity task title:str! done:bool=false owner:user | owner
action list op=list entity=task route=/api/tasks method=GET
action create op=create entity=task route=/api/tasks method=POST
`;
const LOGIN = 'call users.signup email="a@x.com" pass="pw" as u ; user $u ;';

async function verify(steps: string) {
  const root = mkdtempSync(join(tmpdir(), 'era-test-'));
  try {
    const r = applySource(root, `${APP}accept a: ${steps}`);
    assert.deepEqual(r.errors, []);
    return (await verifyApp(root)).receipts[0];
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('verify: status step fails when the status differs', async () => {
  const r = await verify('call users.signup email="a@x.com" pass="pw" => status 418');
  assert.equal(r.pass, false);
  assert.equal(r.steps[1].detail, 'status=201 want=418');
});

test('verify: an expected rejection passes', async () => {
  assert.equal((await verify('call tasks.list => status 403')).pass, true);
});

test('verify: a rejection without a status step still fails', async () => {
  assert.equal((await verify('call tasks.list')).pass, false);
});

test('verify: an unexpected success fails a rejection check', async () => {
  assert.equal((await verify(`${LOGIN} call tasks.list => status 403`)).pass, false);
});

test('verify: status step does not run the action again', async () => {
  const r = await verify(`${LOGIN} call tasks.create title="Buy milk" => status 201 ; => tasks.list count 1`);
  assert.equal(r.pass, true, JSON.stringify(r.steps));
});

test('verify: status 200 passes on an empty list', async () => {
  assert.equal((await verify(`${LOGIN} call tasks.list => status 200`)).pass, true);
});

test('verify: status steps saved by older versions check the last response', async () => {
  const root = mkdtempSync(join(tmpdir(), 'era-test-'));
  try {
    applySource(root, APP);
    const step = (status: number) => JSON.stringify([{ op: 'add', path: '/domains/tasks/accept/a', value: { steps: [
      { do: 'call', action: 'tasks.list' }, { do: 'expect', status, action: 'tasks.list' }] } }]);
    applySource(root, step(403));
    assert.equal((await verifyApp(root)).failed, 0);
    applySource(root, step(200));
    assert.equal((await verifyApp(root)).failed, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
