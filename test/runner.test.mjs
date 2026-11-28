// Real child processes, no network. Everything here runs the same node binary
// that is executing the tests (process.execPath), so the tests are portable.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { run, whichSync } from '../lib/runner.js';

const NODE = process.execPath;

const node = (script, opts) => run(NODE, ['-e', script], opts);

test('runs a real process and captures stdout', async () => {
  const r = await node('console.log("hi")');
  assert.equal(r.ok, true);
  assert.equal(r.code, 0);
  assert.equal(r.signal, null);
  assert.equal(r.stdout, 'hi\n');
  assert.equal(r.stderr, '');
  assert.equal(r.timedOut, false);
  assert.equal(r.truncated, false);
  assert.ok(typeof r.durationMs === 'number' && r.durationMs >= 0);
});

test('captures stderr on its own stream', async () => {
  const r = await node('console.error("boom")');
  assert.equal(r.ok, true);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'boom\n');
});

test('a non-zero exit is reported, not thrown', async () => {
  const r = await node('process.exit(3)');
  assert.equal(r.ok, false);
  assert.equal(r.code, 3);
  assert.equal(r.timedOut, false);
});

test('ENOENT comes back as an object', async () => {
  const r = await run('dsh-definitely-not-a-real-binary-xyz', []);
  assert.equal(r.ok, false);
  assert.equal(r.code, null);
  assert.match(r.stderr, /not found on PATH/);
});

test('a non-string command returns an object instead of throwing', async () => {
  const r = await run(12345, []);
  assert.equal(r.ok, false);
  assert.equal(r.code, null);
  assert.ok(typeof r.stderr === 'string' && r.stderr.length > 0);
});

test('timeout sends SIGTERM, sets timedOut and ok:false', async () => {
  const r = await node('setTimeout(() => {}, 10000)', { timeoutMs: 400 });
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
  assert.equal(r.code, null);
  assert.equal(r.signal, 'SIGTERM');
  assert.ok(r.durationMs < 8000, `durationMs=${r.durationMs}`);
});

test('opts.signal aborts the child', async () => {
  const ac = new AbortController();
  const p = node('setTimeout(() => {}, 10000)', { timeoutMs: 20000, signal: ac.signal });
  setTimeout(() => ac.abort(), 150);
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, false);
  assert.equal(r.code, null);
  assert.equal(r.signal, 'SIGTERM');
});

test('an already-aborted signal resolves immediately', async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await node('setTimeout(() => {}, 10000)', { timeoutMs: 20000, signal: ac.signal });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, false);
  assert.equal(r.code, null);
});

test('stdout truncation keeps the tail and says how much was dropped', async () => {
  const r = await node('process.stdout.write("x".repeat(5000))', { maxBytes: 100 });
  assert.equal(r.truncated, true);
  assert.equal(r.ok, true);
  const prefix = '[truncated, kept last 100 of 5000 bytes]\n';
  assert.ok(r.stdout.startsWith(prefix), r.stdout.slice(0, 80));
  assert.equal(r.stdout.length, prefix.length + 100);
  assert.equal(r.stdout.slice(prefix.length), 'x'.repeat(100));
});

test('stderr truncation is independent from stdout', async () => {
  const r = await node('process.stderr.write("y".repeat(300));process.stdout.write("ok")', { maxBytes: 50 });
  assert.equal(r.truncated, true);
  assert.equal(r.stdout, 'ok');
  assert.match(r.stderr, /^\[truncated, kept last 50 of 300 bytes\]\n/);
});

test('no truncation marker when output fits', async () => {
  const r = await node('process.stdout.write("z".repeat(10))', { maxBytes: 100 });
  assert.equal(r.truncated, false);
  assert.equal(r.stdout, 'z'.repeat(10));
});

test('opts.input is written to stdin and closed', async () => {
  const script = [
    'let d = "";',
    'process.stdin.on("data", (c) => { d += c; });',
    'process.stdin.on("end", () => { process.stdout.write(d.toUpperCase()); });',
  ].join('');
  const r = await run(NODE, ['-e', script], { input: 'abc' });
  assert.equal(r.ok, true);
  assert.equal(r.stdout, 'ABC');
});

test('opts.env is merged over process.env', async () => {
  const r = await run(NODE, ['-e', 'process.stdout.write(String(process.env.DSH_TEST_VALUE))'], {
    env: { DSH_TEST_VALUE: 'merged-ok' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.stdout, 'merged-ok');
});

test('opts.cwd is honoured', async () => {
  const dir = fs.realpathSync(os.tmpdir());
  const r = await run(NODE, ['-e', 'process.stdout.write(process.cwd())'], { cwd: dir });
  assert.equal(r.ok, true);
  assert.equal(fs.realpathSync(r.stdout), dir);
});

test('whichSync resolves an absolute path it is given', () => {
  const found = whichSync(NODE);
  assert.equal(found, path.resolve(NODE));
});

test('whichSync returns null for a missing binary', () => {
  assert.equal(whichSync('dsh-definitely-not-a-real-binary-xyz'), null);
});

test('whichSync honours opts.dirs', () => {
  const dir = path.dirname(NODE);
  const found = whichSync('node', { dirs: [dir] });
  if (process.platform === 'win32') {
    assert.ok(found, 'PATHEXT lookup should find node.exe');
    assert.match(path.basename(found).toLowerCase(), /^node\.exe$/);
  } else {
    assert.ok(found === null || path.basename(found) === 'node');
  }
});

test('whichSync skips directories that do not exist', () => {
  assert.equal(whichSync('node', { dirs: [path.join(os.tmpdir(), 'dsh-no-such-dir-xyz')] }), null);
});

/* ------------------------------------------------- Windows .cmd shims */
// `spawn` cannot execute a .cmd/.bat directly (Windows resolves only .exe, and
// Node ≥ 20.12.2 raises EINVAL for a shell script). Every npm-installed harness
// is `<name>.cmd`, so the runner routes those through `cmd.exe /d /s /c` — and
// that route has to keep arguments, metacharacters and the exit code intact.

test('runs a .cmd shim through cmd.exe with the arguments intact', {
  skip: process.platform !== 'win32' ? 'Windows only' : false,
}, async (t) => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-cmd-shim-'));
  t.after(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  // Mimic an npm bin shim: forward %* to a real program, the way
  // `cli-anything-*.cmd` forwards to node. This is the shape A5 broke.
  const script = path.join(dir, 'argv.cjs');
  await fs.promises.writeFile(
    script,
    'process.stdout.write(JSON.stringify(process.argv.slice(2)));\nprocess.exit(7);\n',
    'utf8',
  );
  const shim = path.join(dir, 'cli-anything-probe.cmd');
  await fs.promises.writeFile(
    shim,
    ['@echo off', `"${NODE}" "${script}" %*`, '',].join('\r\n'),
    'utf8',
  );

  const result = await run(shim, ['hello world', 'a&b', '--flag=x']);
  assert.equal(result.notFound, false);
  assert.equal(result.code, 7, JSON.stringify(result));
  assert.deepEqual(JSON.parse(result.stdout), ['hello world', 'a&b', '--flag=x']);
});

test('a .cmd shim that does not exist still reports notFound', {
  skip: process.platform !== 'win32' ? 'Windows only' : false,
}, async () => {
  const result = await run(path.join(os.tmpdir(), 'dsh-no-such-shim-xyz.cmd'), []);
  assert.equal(result.ok, false);
  assert.equal(result.notFound, true);
});
