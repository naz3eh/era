// Keeps docs/ true: generated files match their sources, every link works,
// and every example in the docs still does what the page says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../src/commands.ts';
import { REPO, staleFiles } from '../../../scripts/docs/build.ts';
import { outputMatches, runPage } from '../../../scripts/docs/examples.ts';
import { headings } from '../../../scripts/docs/markdown.ts';
import { PAGES, SITE } from '../../../scripts/docs/pages.ts';

const read = (f: string) => readFileSync(join(REPO, f), 'utf8');
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts');

test('docs: generated files are up to date (run node scripts/docs/build.ts)', async () => {
  assert.deepEqual(await staleFiles(), []);
});

test('docs: the command table lists exactly the commands and flags cli.ts reads', () => {
  const cases = read('packages/era/src/cli.ts').split(/^ {4}case '/m).slice(1).map(c => ({ name: c.slice(0, c.indexOf("'")), body: c }));
  const inCode = new Map<string, string[]>();
  for (const { name, body } of cases) {
    if (name === 'help' || name === '--help') continue;
    const flags = [...body.matchAll(/\bargs(?:\.(\w+)|\['([\w-]+)'\])/g)].map(m => m[1] ?? m[2]).filter(f => f !== '_');
    inCode.set(name, [...new Set(flags)].sort());
  }
  assert.deepEqual(Object.fromEntries(COMMANDS.map(c => [c.name, c.flags.map(f => f.flag).sort()])), Object.fromEntries(inCode));
});

test('docs: every internal link and anchor resolves', () => {
  const files = [...PAGES.flatMap(p => [`docs/${p.path}.md`, `docs/${p.path}.html`]), 'llms.txt', 'llms-full.txt', 'AGENTS.md', 'README.md', 'index.html'];
  const anchors = (f: string): Set<string> => new Set(f.endsWith('.html') ? [...read(f).matchAll(/\bid="([^"]+)"/g)].map(m => m[1]) : headings(read(f)).map(h => h.id));
  const bad: string[] = [];
  for (const f of files) {
    const text = f.endsWith('.html') ? read(f) : read(f).replace(/^```[\s\S]*?^```$/gm, '');
    const hrefs = f.endsWith('.html') ? [...text.matchAll(/(?:href|src)="([^"]+)"/g)].map(m => m[1]) : [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
    for (const href of hrefs) {
      const local = href === SITE || href.startsWith(`${SITE}/`) ? href.slice(SITE.length) || '/' : href;
      if (/^[a-z]+:/.test(local)) continue;
      const [path, hash] = local.split('#');
      let to = path === '' ? f : path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(f), path);
      if (to === '' || to === '.' || to === './' || to.endsWith('/')) to = posix.join(to, 'index.html');
      if (!existsSync(join(REPO, to))) bad.push(`${f}: ${href}`);
      else if (hash && /\.(html|md)$/.test(to) && !anchors(to).has(hash)) bad.push(`${f}: ${href} (no such anchor)`);
    }
  }
  assert.deepEqual(bad, []);
});

test('docs: output comparison is strict apart from times and ...', () => {
  assert.ok(outputMatches('a (1.0ms)\n...\nz', 'a (2.34ms)\nb\nc\nz\n'));
  assert.ok(!outputMatches('1/1 pass', '0/1 pass\n'));
  assert.ok(!outputMatches('a', 'a\nb\n'));
});

test('docs: examples', { concurrency: 6 }, async t => {
  await Promise.all([...PAGES.map(p => p.path), 'AGENTS'].map(path => t.test(path, async t => {
    const r = await runPage(path);
    for (const s of r.skipped) t.diagnostic(`not run (set ERA_DOCS_NETWORK=1): ${s.split('\n')[0]}`);
  })));
});

test('the era command works through a symlink, as npm installs it', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'era-test-')));
  try {
    symlinkSync(CLI, join(dir, 'era'));
    const out = execFileSync(process.execPath, [join(dir, 'era'), 'tokens', 'hello world'], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
    assert.equal(out, '4\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
