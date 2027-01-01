// Regression: every shipped example app must pass era check + era verify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadApp } from '../src/graph/store.ts';
import { checkApp } from '../src/check/checker.ts';
import { verifyApp } from '../src/verify.ts';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const APPS = ['todo', 'booking', 'dashboard', 'crud-auth'];

for (const app of APPS) {
  test(`example ${app}: check clean + all verify receipts pass`, async () => {
    const root = join(EXAMPLES, app);
    const { errors, checked } = checkApp(loadApp(root), root);
    assert.equal(errors.length, 0, JSON.stringify(errors));
    assert.ok(checked > 0);
    const v = await verifyApp(root);
    assert.equal(v.failed, 0, JSON.stringify(v.receipts.filter(r => !r.pass)));
    assert.ok(v.passed > 0);
  });
}
