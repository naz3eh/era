// Syntax bake-off runner (whitepaper 3.1, Week-1 Day-1 criterion).
// For every representative edit, applies the slice-op and JSON Patch
// encodings to fresh copies of fixture/, then records:
//   - tokens: deterministic countTokens() of the wire text
//   - ops: mutation ops produced
//   - firstPass: apply succeeded AND era check reports zero errors
//   - equivalent: slice result graph == patch result graph (stable diff)
// Winner = format with fewer total tokens among edits that are both
// first-pass valid and equivalent. Writes results.json.
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySource } from '../../packages/era/src/ops.ts';
import { loadApp } from '../../packages/era/src/graph/store.ts';
import { checkApp } from '../../packages/era/src/check/checker.ts';
import { countTokens } from '../../packages/era/src/tokens.ts';
import { EDITS, type BakeoffEdit } from './edits.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixture');
const OUT = join(HERE, 'results.json');

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function graphSnapshot(root: string): string {
  const app = loadApp(root);
  const parts: string[] = [];
  for (const [gid, n] of [...app.nodes.entries()].sort())
    parts.push(`${gid}|${n.kind}|${stable(n.spec)}`);
  for (const [d, m] of [...app.domains.entries()].sort())
    parts.push(`domain:${d}|${stable(m)}`);
  return parts.join('\n');
}

interface FormatResult {
  tokens: number; ops: number; applied: boolean; checkErrors: number;
  firstPass: boolean; ms: number; error?: string;
}

function runOne(base: string, edit: BakeoffEdit, format: 'slice' | 'jsonpatch'): { dir: string; res: FormatResult } {
  const dir = mkdtempSync(join(tmpdir(), 'era-bo-'));
  cpSync(base, dir, { recursive: true });
  for (const [p, content] of Object.entries(edit.files ?? {})) {
    const fp = join(dir, p);
    mkdirSync(dirname(fp), { recursive: true });
    writeFileSync(fp, content);
  }
  const src = format === 'slice' ? edit.slice : edit.patch;
  const t0 = performance.now();
  let applied = false, ops = 0, error: string | undefined;
  try {
    const r = applySource(dir, src, { format });
    applied = true; ops = r.ops;
  } catch (e) {
    error = e instanceof Error ? `${(e as { code?: string }).code ?? 'ERR'}: ${e.message}` : String(e);
  }
  const ms = performance.now() - t0;
  let checkErrors = -1;
  if (applied) {
    const app = loadApp(dir);
    checkErrors = checkApp(app, dir).errors.length;
  }
  return { dir, res: { tokens: countTokens(src), ops, applied, checkErrors, firstPass: applied && checkErrors === 0, ms, error } };
}

// materialize fixture once, snapshot as pristine base (outside the source dir)
const baseTmp = mkdtempSync(join(tmpdir(), 'era-bo-base-'));
applySource(baseTmp, readFileSync(join(FIXTURE, 'app.era'), 'utf8'), { format: 'slice' });
const baseCheck = checkApp(loadApp(baseTmp), baseTmp).errors.length;
if (baseCheck !== 0) { console.error(`fixture check failed: ${baseCheck} errors`); process.exit(1); }
const SNAP = mkdtempSync(join(tmpdir(), 'era-bo-snap-'));
cpSync(baseTmp, SNAP, { recursive: true });
rmSync(baseTmp, { recursive: true, force: true });

const results = [];
for (const edit of EDITS) {
  const slice = runOne(SNAP, edit, 'slice');
  const patch = runOne(SNAP, edit, 'jsonpatch');
  const equivalent = slice.res.applied && patch.res.applied
    ? graphSnapshot(slice.dir) === graphSnapshot(patch.dir)
    : false;
  results.push({
    id: edit.id, title: edit.title,
    slice: slice.res, jsonpatch: patch.res, equivalent,
  });
  rmSync(slice.dir, { recursive: true, force: true });
  rmSync(patch.dir, { recursive: true, force: true });
}

const totals = (k: 'slice' | 'jsonpatch') => {
  const rows = results.filter(r => (r as never)[k].firstPass && r.equivalent);
  return {
    tokens: rows.reduce((a, r) => a + (r as never)[k].tokens, 0),
    ops: rows.reduce((a, r) => a + (r as never)[k].ops, 0),
    edits: rows.length,
  };
};
const sliceTot = totals('slice'), patchTot = totals('jsonpatch');
const winner = sliceTot.tokens <= patchTot.tokens ? 'slice' : 'jsonpatch';

const out = {
  tokenizer: 'deterministic countTokens (see packages/era/src/tokens.ts)',
  fixture: 'benchmarks/syntax-bakeoff/fixture/app.era',
  edits: results.length,
  totals: { slice: sliceTot, jsonpatch: patchTot },
  winner,
  rule: 'fewest total tokens across first-pass-valid, graph-equivalent edits',
  results,
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');

console.log('edit'.padEnd(26), 'format'.padEnd(10), 'tok'.padStart(5), 'ops'.padStart(4), 'valid'.padStart(6), 'equiv'.padStart(6), 'ms'.padStart(7));
for (const r of results) {
  for (const k of ['slice', 'jsonpatch'] as const) {
    const f = (r as never)[k] as FormatResult;
    console.log(`${r.id.padEnd(26)} ${k.padEnd(10)} ${String(f.tokens).padStart(5)} ${String(f.ops).padStart(4)} ${String(f.firstPass).padStart(6)} ${String(k === 'slice' ? r.equivalent : r.equivalent).padStart(6)} ${f.ms.toFixed(1).padStart(7)}${f.error ? '  ' + f.error : ''}`);
  }
}
console.log(`\ntotals (valid+equivalent edits): slice=${sliceTot.tokens}tok/${sliceTot.ops}ops  jsonpatch=${patchTot.tokens}tok/${patchTot.ops}ops`);
console.log(`winner: ${winner}`);
console.log(`wrote ${OUT}`);
