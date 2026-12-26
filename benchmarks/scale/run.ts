// Scale-suite runner: generates 10/100/1000-screen apps, applies the same
// 5 edits (3 local + 2 cross-domain), and measures whether context tokens
// stay O(1) and incremental check/verify wall time tracks subgraph size.
//
// Usage: node --experimental-strip-types run.ts [--sizes 10,100,1000]
// Writes results.json next to this file. Real measured output only.
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { applySource } from '../../packages/era/src/ops.ts';
import { loadApp } from '../../packages/era/src/graph/store.ts';
import { checkApp } from '../../packages/era/src/check/checker.ts';
import { verifyApp } from '../../packages/era/src/verify.ts';
import { l0, l2 } from '../../packages/era/src/graph/manifest.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i !== -1 ? process.argv[i + 1] : d; };
const SIZES = arg('sizes', '10,100,1000').split(',').map(Number);
const GEN_DOMAINS: Record<number, number> = { 10: 2, 100: 5, 1000: 20 };

const time = <T>(fn: () => T): { v: T; ms: number } => {
  const t0 = performance.now(); const v = fn();
  return { v, ms: performance.now() - t0 };
};
const timeAsync = async <T>(fn: () => Promise<T>): Promise<{ v: T; ms: number }> => {
  const t0 = performance.now(); const v = await fn();
  return { v, ms: performance.now() - t0 };
};

// The same 5 edits at every scale. Targets use d00 (first) and the last
// domain; gen.ts names domains d00..dNN with itemN/listN/createN nodes.
function editsFor(domains: number): { name: string; src: string; target: string; cross: boolean }[] {
  const last = `d${String(domains - 1).padStart(2, '0')}`;
  const lastItem = `item${domains - 1}`;
  return [
    { name: 'e1-local-entity-field', cross: false, target: 'd00.item0',
      src: `domain d00\nentity item0 title:str! done:bool=false qty:int=1 note:str=hi | any\n` },
    { name: 'e2-local-action', cross: false, target: 'd00.ping',
      src: `domain d00\naction ping op=create entity=item0 route=/api/d00/ping method=POST\n` },
    { name: 'e3-local-screen', cross: false, target: 'd00.extra',
      src: `domain d00\nscreen extra @/d00/extra + text "extra" + list d00.list0 fields=title\n` },
    { name: 'e4-cross-entity-ref', cross: true, target: 'd00.item0',
      src: `domain d00 imports=${last}\nentity item0 title:str! done:bool=false qty:int=1 note:str=hi peer:${lastItem} | any\n` },
    { name: 'e5-cross-screen-bind', cross: true, target: `${last}.xdom`,
      src: `domain ${last} imports=d00\nscreen xdom @/${last}/xdom + list d00.list0 fields=title + form xf action=d00.create0 fields=title:str!\n` },
  ];
}

interface EditResult {
  edit: string; cross: boolean; rev: number;
  applyMs: number; applyErrors: number;
  ctxTokens: number; l0tokens: number;
  checkSinceMs: number; checkSinceNodes: number;
  checkFullMs: number; checkFullNodes: number; checkFullErrors: number;
  verifySinceMs: number; verifySincePassed: number; verifySinceFailed: number;
  verifyFullMs: number; verifyFullPassed: number; verifyFullFailed: number;
}

async function runSize(screens: number): Promise<{ size: number; domains: number; nodes: number; genMs: number; l0tokens: number; edits: EditResult[] }> {
  const domains = GEN_DOMAINS[screens] ?? Math.max(2, Math.round(screens / 50));
  const root = mkdtempSync(join(tmpdir(), `era-scale-${screens}-`));
  try {
    // generate app.era inline (same layout as gen.ts) and apply it
    const per = Math.ceil(screens / domains);
    const lines: string[] = [];
    for (let d = 0; d < domains; d++) {
      const dn = `d${String(d).padStart(2, '0')}`;
      lines.push(`domain ${dn} exports=item${d},list${d},create${d}`);
      lines.push(`entity item${d} title:str! done:bool=false qty:int=1 | any`);
      lines.push(`action list${d} op=list entity=item${d} route=/api/${dn}/items method=GET`);
      lines.push(`action create${d} op=create entity=item${d} route=/api/${dn}/items method=POST`);
      const n = d === domains - 1 ? screens - per * (domains - 1) : per;
      for (let s = 0; s < n; s++) {
        const sn = `s${String(s).padStart(3, '0')}`;
        lines.push(`screen ${sn} @/${dn}/${sn} + text "${dn} ${sn}" + list ${dn}.list${d} fields=title,done,qty + form f${sn} action=${dn}.create${d} fields=title:str!,done:bool=false,qty:int=1`);
      }
      lines.push(`ok ${dn}-flow: call ${dn}.create${d} title="${dn}-item" => ${dn}.list${d} has title="${dn}-item" ; view /${dn}/s000 contains "${dn} s000"`);
    }
    const genSrc = lines.join('\n') + '\n';
    const tGen = time(() => applySource(root, genSrc, { check: true }));
    if (tGen.v.errors.length) throw new Error(`baseline check failed: ${JSON.stringify(tGen.v.errors.slice(0, 3))}`);

    const edits = editsFor(domains);
    const results: EditResult[] = [];
    let prevRev = 1;
    for (const e of edits) {
      const appBefore = loadApp(root);
      const tApply = time(() => applySource(root, e.src, { check: false }));
      const app = loadApp(root);
      const rev = app.rev;
      const ctx = l2(app, e.target, 2000);
      const m0 = l0(app);
      const tCheckSince = time(() => checkApp(app, root, prevRev));
      const tCheckFull = time(() => checkApp(app, root));
      const tVerifySince = await timeAsync(() => verifyApp(root, { since: prevRev }));
      const tVerifyFull = await timeAsync(() => verifyApp(root));
      results.push({
        edit: e.name, cross: e.cross, rev,
        applyMs: tApply.ms, applyErrors: tApply.v.errors.length,
        ctxTokens: ctx.tokens, l0tokens: m0.tokens,
        checkSinceMs: tCheckSince.ms, checkSinceNodes: tCheckSince.v.checked,
        checkFullMs: tCheckFull.ms, checkFullNodes: tCheckFull.v.checked, checkFullErrors: tCheckFull.v.errors.length,
        verifySinceMs: tVerifySince.ms, verifySincePassed: tVerifySince.v.passed, verifySinceFailed: tVerifySince.v.failed,
        verifyFullMs: tVerifyFull.ms, verifyFullPassed: tVerifyFull.v.passed, verifyFullFailed: tVerifyFull.v.failed,
      });
      prevRev = rev;
      void appBefore;
    }
    const app = loadApp(root);
    return { size: screens, domains, nodes: app.nodes.size, genMs: tGen.ms, l0tokens: l0(app).tokens, edits: results };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const sizes = SIZES;
const out: Record<string, unknown> = { generatedAt: new Date().toISOString(), node: process.version, sizes: {} };
for (const s of sizes) {
  const r = await runSize(s);
  (out.sizes as Record<string, unknown>)[String(s)] = r;
  console.log(`\n=== ${s} screens / ${r.domains} domains / ${r.nodes} nodes (gen+check ${r.genMs.toFixed(0)}ms, L0 ${r.l0tokens} tok) ===`);
  for (const e of r.edits) {
    console.log(`  ${e.edit.padEnd(24)} rev${e.rev} apply=${e.applyMs.toFixed(1)}ms ctx=${e.ctxTokens}tok | check since=${e.checkSinceMs.toFixed(1)}ms/${e.checkSinceNodes}n full=${e.checkFullMs.toFixed(1)}ms/${e.checkFullNodes}n err=${e.checkFullErrors} | verify since=${e.verifySinceMs.toFixed(1)}ms ${e.verifySincePassed}p/${e.verifySinceFailed}f full=${e.verifyFullMs.toFixed(1)}ms ${e.verifyFullPassed}p/${e.verifyFullFailed}f`);
  }
}
const outPath = join(HERE, 'results.json');
writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
console.log(`\nwrote ${outPath}`);
