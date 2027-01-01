import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initApp } from '../src/graph/store.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

// A taken port can never open, so the URL must not be printed for it.
test('era serve prints its URL only once the port is open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'era-serve-'));
  const taken = createServer().listen(0, '127.0.0.1');
  try {
    initApp(root);
    await once(taken, 'listening');
    const { port } = taken.address() as AddressInfo;
    const child = spawn(process.execPath, ['--experimental-strip-types', CLI, 'serve', '--root', root, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const [code] = await once(child, 'close');
    assert.notEqual(code, 0);
    assert.match(err, /EADDRINUSE/);
    assert.equal(out, '');
  } finally {
    taken.close();
    rmSync(root, { recursive: true, force: true });
  }
});
