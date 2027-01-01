import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countTokens } from '../src/tokens.ts';

test('word pricing: short words 1 token, long words scale', () => {
  assert.equal(countTokens('tasks'), 2); // ceil(5/4)
  assert.equal(countTokens('task'), 1); // ceil(4/4)
  assert.equal(countTokens('verification'), 3); // ceil(12/4)
  assert.equal(countTokens('a'), 1);
});

test('punctuation and symbols count individually', () => {
  assert.equal(countTokens('a=b'), 3);
  assert.equal(countTokens('{}'), 2);
  assert.equal(countTokens('->'), 2);
});

test('whitespace is free', () => {
  assert.equal(countTokens('  x  '), 1);
  assert.equal(countTokens('a b'), 2);
});

test('deterministic and monotone-ish on realistic snippets', () => {
  const a = countTokens('entity task title:str done:bool owner:user | own');
  const b = countTokens('entity task title:str done:bool owner:user | own');
  assert.equal(a, b);
  assert.ok(a > 5 && a < 40, `unexpected count ${a}`);
});
