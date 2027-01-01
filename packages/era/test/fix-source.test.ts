// `era fix --apply` must repair the source as well as the graph: applying the
// same file again, on top of the graph or from scratch, has to stay clean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EraAdapter } from '../../../benchmarks/harness/stacks/era.ts';

const CLI = join(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli.ts');

function era(root: string, ...args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, ['--experimental-strip-types', CLI, ...args], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

const HANDLER = 'export async function handle() { return { ok: true }; }\n';

async function withApp(files: Record<string, string>, fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'era-test-'));
  try {
    mkdirSync(join(root, 'handlers'));
    writeFileSync(join(root, 'handlers', 'h.ts'), HANDLER);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text);
    await fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const read = (root: string, f = 'app.era') => readFileSync(join(root, f), 'utf8');

function assertClean(root: string, nodes: number): void {
  const c = era(root, 'check');
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, new RegExp(`ok ${nodes} node`), c.out);
}

// apply (broken) -> fix --apply -> re-apply in place and from scratch
function fixAndReapply(root: string, files: string[], code: string, nodes: number): void {
  let out = '';
  for (const f of files) { const r = era(root, 'apply', f); out += r.out; }
  assert.match(out, new RegExp(code), out);
  const fix = era(root, 'fix', '--apply');
  assert.equal(fix.code, 0, fix.out);
  assert.doesNotMatch(fix.out, /warning/, fix.out);
  assertClean(root, nodes);
  const fixed = files.map(f => read(root, f));
  for (const f of files) { const r = era(root, 'apply', f); assert.equal(r.code, 0, r.out); }
  assertClean(root, nodes);

  const fresh = mkdtempSync(join(tmpdir(), 'era-test-'));
  try {
    cpSync(join(root, 'handlers'), join(fresh, 'handlers'), { recursive: true });
    for (const f of files) { cpSync(join(root, f), join(fresh, f)); era(fresh, 'apply', f); }
    assertClean(fresh, nodes);
  } finally { rmSync(fresh, { recursive: true, force: true }); }

  assert.equal(era(root, 'fix', '--apply').code, 0);
  assert.deepEqual(files.map(f => read(root, f)), fixed, 'a second fix changes nothing');
}

const ACTION_SCREEN = `domain posts
entity post title:str! | any
action feed op=list entity=post route=/api/feed method=GET
# the public feed
screen feed @/posts + text "feed" + list posts.feed fields=title
accept shows-feed: call posts.feed ;
  => status 200 ;
  view /posts contains "feed"
`;

test('dup name: action + screen renames the screen in app.era', () => withApp({ 'app.era': ACTION_SCREEN }, root => {
  fixAndReapply(root, ['app.era'], 'E_DUP_NAME', 5);
  assert.equal(read(root), ACTION_SCREEN.replace('screen feed @', 'screen feedScreen @'), 'only the screen name changes');
  assert.equal(era(root, 'verify').code, 0);
}));

for (const order of ['action first', 'handler first']) {
  test(`dup name: action + handler renames the handler and its refs (${order})`, () => {
    const action = 'action login route=/api/login method=POST handler=login policy=any';
    const handler = 'handler login file=handlers/h.ts';
    const lines = order === 'action first' ? [action, handler] : [handler, action];
    return withApp({ 'app.era': `domain users\n${lines.join('\n')}\n` }, root => {
      fixAndReapply(root, ['app.era'], 'E_DUP_NAME', 2);
      assert.match(read(root), /action login .* handler=loginImpl /);
      assert.match(read(root), /handler loginImpl file/);
    });
  });
}

test('dup name: a taken replacement name is skipped', () => withApp({
  'app.era': `domain users
action login route=/api/login method=POST handler=users.login policy=any
handler login file=handlers/h.ts
handler loginImpl file=handlers/h.ts
`,
}, root => {
  fixAndReapply(root, ['app.era'], 'E_DUP_NAME', 3);
  assert.match(read(root), /handler=users\.loginImpl2 /);
}));

test('dup name: entity + action is reported, not guessed at', () => withApp({
  'app.era': 'domain shop\nentity sale item:str!\naction sale op=list entity=sale\npolicy p on sale who=any ops=list\n',
}, root => {
  const before = read(root);
  era(root, 'apply', 'app.era');
  const fix = era(root, 'fix', '--apply');
  assert.equal(fix.code, 1, fix.out);
  assert.match(fix.out, /E_DUP_NAME/);
  assert.equal(read(root), before);
}));

test('E_ACTION_MODE: dropped modes are removed from app.era', () => withApp({
  'app.era': `domain sales
entity sale item:str! amount:float! | any
action totals op=list entity=sale handler=h route=/api/totals method=GET compute={"source":"sale","aggregate":[{"fn":"sum","field":"amount","as":"revenue"}]}
action save op=create entity=sale handler=h route=/api/save method=POST
handler h file=handlers/h.ts
`,
}, root => {
  fixAndReapply(root, ['app.era'], 'E_ACTION_MODE', 5);
  assert.match(read(root), /action totals entity=sale route=\/api\/totals method=GET compute=\{/);
  assert.match(read(root), /action save entity=sale handler=h route/);
}));

test('exports/imports: repairs extend the lists in app.era', () => withApp({
  'app.era': `domain users exports=user_policy imports=
entity user email:str! | any
entity team name:str! | any
domain tasks
entity task title:str! owner:user team:team
action list op=list entity=task route=/api/tasks method=GET
`,
}, root => {
  fixAndReapply(root, ['app.era'], 'E_NOT_EXPORTED', 6);
  assert.match(read(root), /^domain users exports=user_policy,user,team/m);
  assert.match(read(root), /^domain tasks imports=users$/m);
}));

test('exports/imports: repairs reach every domain file', () => withApp({
  'users.era': 'domain users\nentity user email:str! | any\n',
  'tasks.era': 'domain tasks\nentity task title:str! owner:user\n',
}, root => {
  fixAndReapply(root, ['users.era', 'tasks.era'], 'E_NOT_EXPORTED', 3);
  assert.match(read(root, 'users.era'), /^domain users exports=user$/m);
  assert.match(read(root, 'tasks.era'), /^domain tasks imports=users$/m);
}));

test('exports/imports: a source with no domain line gets one', () => withApp({
  'app.era': 'entity task title:str! owner:user\ndomain users exports=user\nentity user email:str!\n',
}, root => {
  fixAndReapply(root, ['app.era'], 'E_NOT_IMPORTED', 2);
  assert.match(read(root), /^domain app imports=users\nentity task/);
}));

test('an unrepairable field type does not stop the other repairs', () => withApp({
  'app.era': 'domain a\nentity user x:str!\ndomain b\nentity t owner:a.user f:ref:nope.thing\n',
}, root => {
  era(root, 'apply', 'app.era');
  const fix = era(root, 'fix', '--apply');
  assert.equal(fix.code, 1);
  assert.match(fix.out, /remaining E_FIELD_TYPE/, fix.out);
  assert.match(read(root), /^domain a exports=user$/m);
  assert.match(read(root), /^domain b imports=a$/m);
}));

test('JSON Patch sources are repaired too', () => withApp({
  'app.json': JSON.stringify([
    { op: 'add', path: '/domains/users/entity/user', value: { fields: [{ name: 'email', type: 'str' }] } },
    { op: 'add', path: '/domains/tasks/entity/task', value: { fields: [{ name: 'owner', type: 'user' }] } },
    { op: 'add', path: '/domains/tasks/action/list', value: { op: 'list', entity: 'task', handler: 'h', route: '/x', method: 'GET' } },
    { op: 'add', path: '/domains/tasks/handler/h', value: { file: 'handlers/h.ts' } },
  ]),
}, root => fixAndReapply(root, ['app.json'], 'E_ACTION_MODE', 4)));

test('a stale app.era left by an older fix is repaired', () => withApp({
  'app.era': 'domain sales\nentity sale amount:float! | any\naction all op=list entity=sale handler=h\nhandler h file=handlers/h.ts\n',
}, root => {
  const stale = read(root);
  era(root, 'apply', 'app.era');
  era(root, 'fix', '--apply');
  writeFileSync(join(root, 'app.era'), stale); // graph clean, source not
  assertClean(root, 4);
  assert.equal(era(root, 'fix', '--apply').code, 0);
  assert.equal(era(root, 'apply', 'app.era').code, 0);
  assertClean(root, 4);
}));

// ---- benchmark harness ----
const BROKEN = 'domain sales\nentity sale amount:float! | any\naction all op=list entity=sale handler=h\nhandler h file=handlers/h.ts\n';

test('harness build stays clean after fix --apply', () => withApp({ 'app.era': BROKEN }, async root => {
  era(root, 'apply', 'app.era');
  era(root, 'fix', '--apply');
  const b = await new EraAdapter().build(root);
  assert.equal(b.ok, true, b.log);
  assertClean(root, 4);
}));

test('harness build keeps a graph the agent repaired without updating app.era', () => withApp({ 'app.era': BROKEN }, async root => {
  const repair = 'domain sales\naction all handler=h entity=sale\n';
  for (const touch of ['', '# edited after the last apply\n']) {
    writeFileSync(join(root, 'app.era'), BROKEN);
    era(root, 'apply', 'app.era');
    writeFileSync(join(root, 'patch.era'), repair);
    era(root, 'apply', 'patch.era');
    writeFileSync(join(root, 'app.era'), BROKEN + touch);
    const b = await new EraAdapter().build(root);
    assert.equal(b.ok, true, b.log);
    assertClean(root, 4);
  }
}));

test('harness build applies app.era when it is new or has clean unapplied edits', () => withApp({
  'app.era': 'domain sales\nentity sale amount:float! | any\n',
}, async root => {
  assert.equal((await new EraAdapter().build(root)).ok, true);
  assertClean(root, 2);
  writeFileSync(join(root, 'app.era'), read(root) + 'action all op=list entity=sale\n');
  assert.equal((await new EraAdapter().build(root)).ok, true);
  assertClean(root, 3);
}));

test('harness build still fails when the graph and app.era are both broken', () => withApp({ 'app.era': BROKEN }, async root => {
  era(root, 'apply', 'app.era');
  assert.equal((await new EraAdapter().build(root)).ok, false);
}));

test('era check counts only errors fix --apply can repair', () => withApp({
  'app.era': 'domain a\nentity user x:str!\ndomain b\nentity t owner:a.user f:nope\n',
}, root => {
  era(root, 'apply', 'app.era');
  const before = era(root, 'check');
  assert.match(before.out, /E_NOT_EXPORTED/, before.out);
  assert.match(before.out, /E_FIELD_TYPE/, before.out);
  assert.match(before.out, /^1 auto-repairable/m, before.out);
  // once the export and import are repaired, only the field type is left
  era(root, 'fix', '--apply');
  const after = era(root, 'check');
  assert.match(after.out, /E_FIELD_TYPE/, after.out);
  assert.doesNotMatch(after.out, /auto-repairable/, after.out);
}));

test('fix --apply reports a source that deletes a missing node, and keeps going', () => withApp({
  'app.era': 'domain a\nentity n x:str! | any\naction l op=list entity=n handler=h\nhandler h file=handlers/h.ts\n',
  'del.era': 'domain a\ndelete entity ghost\n',
}, root => {
  era(root, 'apply', 'app.era');
  era(root, 'apply', 'del.era');
  const fix = era(root, 'fix', '--apply');
  assert.equal(fix.code, 1, fix.out);
  assert.match(fix.out, /fixed E_ACTION_MODE/, fix.out);
  assert.match(fix.out, /remaining E_NODE_MISSING a\.ghost/, fix.out);
}));
