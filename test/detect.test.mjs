// No network. The only socket touched is a loopback listener this file starts itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import { detectEnvironment, probeRequirements } from '../lib/detect.js';

function fakeProbe(map) {
  return (name) => (Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null);
}

test('detectEnvironment reports resolved tools and never throws', async () => {
  const probe = fakeProbe({
    python: 'D:\\fake\\python.exe',
    pip: 'D:\\fake\\pip.exe',
    git: 'D:\\fake\\git.exe',
    'cli-hub': 'D:\\fake\\cli-hub.exe',
  });
  const r = await detectEnvironment({ force: true, probe });

  assert.equal(r.platform, process.platform);
  assert.equal(r.python.ok, true);
  assert.equal(r.python.path, 'D:\\fake\\python.exe');
  // The fake binary does not exist, so --version fails: null, not a throw.
  assert.equal(r.python.version, null);
  assert.equal(r.pip.ok, true);
  assert.equal(r.git.ok, true);
  assert.equal(r.cliHub.ok, true);
  assert.equal(r.cliHub.path, 'D:\\fake\\cli-hub.exe');
  assert.ok(Array.isArray(r.pathEntries) && r.pathEntries.length > 0);
});

test('detectEnvironment reports ok:false when nothing resolves', async () => {
  const r = await detectEnvironment({ force: true, probe: () => null });
  assert.equal(r.python.ok, false);
  assert.equal(r.python.path, null);
  assert.equal(r.pip.ok, false);
  assert.equal(r.git.ok, false);
  assert.equal(r.cliHub.ok, false);
  assert.ok(Array.isArray(r.pathEntries));
});

test('detectEnvironment caches for 60s and force re-probes', async () => {
  let calls = 0;
  const probe = (name) => {
    calls++;
    return name === 'git' ? 'D:\\fake\\git.exe' : null;
  };

  const first = await detectEnvironment({ probe });
  assert.equal(first.git.ok, true);
  const afterFirst = calls;
  assert.ok(afterFirst > 0);

  await detectEnvironment({ probe });
  assert.equal(calls, afterFirst, 'second call must come from the cache');

  await detectEnvironment({ probe, force: true });
  assert.ok(calls > afterFirst, 'force must bypass the cache');
});

test('detectEnvironment returns a copy, so callers cannot poison the cache', async () => {
  const probe = fakeProbe({ git: 'D:\\fake\\git.exe' });
  const a = await detectEnvironment({ force: true, probe });
  a.git.ok = false;
  a.pathEntries.length = 0;
  const b = await detectEnvironment({ probe });
  assert.equal(b.git.ok, true);
  assert.ok(b.pathEntries.length > 0);
});

test('detectEnvironment works against the real machine', async () => {
  const r = await detectEnvironment({ force: true });
  assert.equal(r.platform, process.platform);
  assert.ok(Array.isArray(r.pathEntries) && r.pathEntries.length > 0);
  assert.equal(typeof r.python.ok, 'boolean');
  assert.equal(typeof r.pip.ok, 'boolean');
  assert.equal(typeof r.git.ok, 'boolean');
  assert.equal(typeof r.cliHub.ok, 'boolean');
});

// ---------------------------------------------------------------------------
// probeRequirements
// ---------------------------------------------------------------------------

test('null / empty / "nothing" are ready', async () => {
  for (const entry of [null, {}, { requires: null }, { requires: '' }, { requires: 'nothing' }]) {
    const r = await probeRequirements(entry);
    assert.equal(r.verdict, 'ready', JSON.stringify(entry));
    assert.ok(Array.isArray(r.checks));
  }
});

test('a non-string requires is unknown, not ready', async () => {
  const r = await probeRequirements({ requires: 42 });
  assert.equal(r.verdict, 'unknown');
  assert.match(r.notes.join(' '), /not text/);
});

test('an ENV_VAR name becomes needs-api-key', async () => {
  const name = 'DSH_TEST_UNSET_API_KEY_XYZ';
  delete process.env[name];

  const missing = await probeRequirements({ requires: name });
  assert.equal(missing.verdict, 'needs-api-key');
  assert.equal(missing.checks[0].ok, false);
  assert.match(missing.notes.join(' '), /not set/);

  process.env[name] = '1';
  try {
    const present = await probeRequirements({ requires: name });
    assert.equal(present.verdict, 'needs-api-key');
    assert.equal(present.checks[0].ok, true);
    assert.match(present.notes.join(' '), /is set/);
  } finally {
    delete process.env[name];
  }
});

test('a localhost service is probed over loopback TCP', async () => {
  const server = net.createServer((s) => s.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const up = await probeRequirements({ requires: `Ollama running at localhost:${port}` });
    assert.equal(up.verdict, 'needs-service');
    assert.equal(up.checks[0].ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const down = await probeRequirements({ requires: `Ollama running at localhost:${port}` });
  assert.equal(down.verdict, 'needs-service');
  assert.equal(down.checks[0].ok, false);
});

test('a service string with no host:port is unknown', async () => {
  const r = await probeRequirements({ requires: 'some localhost service, see docs' });
  assert.equal(r.verdict, 'unknown');
  assert.match(r.notes.join(' '), /Could not parse/);
});

test('apt install lines are reported as missing deps and rewritten on Windows', async () => {
  const win = await probeRequirements(
    { requires: 'apt install ffmpeg' },
    { platform: 'win32', probe: () => null },
  );
  assert.equal(win.verdict, 'missing-deps');
  assert.equal(win.checks[0].label, 'ffmpeg');
  assert.equal(win.checks[0].ok, false);
  assert.equal(win.checks[0].hint, 'install the matching desktop app (Windows has no apt)');
  assert.doesNotMatch(win.checks[0].hint, /apt install/);

  const linux = await probeRequirements(
    { requires: 'apt install ffmpeg' },
    { platform: 'linux', probe: () => null },
  );
  assert.equal(linux.verdict, 'missing-deps');
  assert.match(linux.checks[0].hint, /apt install ffmpeg/);
});

test('apt install resolves to ready when the package is on PATH', async () => {
  const r = await probeRequirements(
    { requires: 'apt install ffmpeg' },
    { platform: 'linux', probe: (n) => (n === 'ffmpeg' ? '/usr/bin/ffmpeg' : null) },
  );
  assert.equal(r.verdict, 'ready');
  assert.equal(r.checks[0].ok, true);
  assert.match(r.checks[0].hint, /\/usr\/bin\/ffmpeg/);
});

test('bare command names resolve per token', async () => {
  const ready = await probeRequirements(
    { requires: 'git, python>=3.9' },
    { platform: 'linux', probe: (n) => `/usr/bin/${n}` },
  );
  assert.equal(ready.verdict, 'ready');
  assert.deepEqual(ready.checks.map((c) => c.label), ['git', 'python']);

  const missing = await probeRequirements(
    { requires: 'git, python' },
    { platform: 'linux', probe: (n) => (n === 'git' ? '/usr/bin/git' : null) },
  );
  assert.equal(missing.verdict, 'missing-deps');
  assert.match(missing.notes.join(' '), /python/);
});

test('prose requirements stay unknown instead of guessing ready', async () => {
  for (const requires of ['a GPU with 8GB VRAM', 'some proprietary SDK', 'see the docs']) {
    const r = await probeRequirements({ requires }, { probe: () => '/usr/bin/x' });
    assert.equal(r.verdict, 'unknown', requires);
    assert.equal(r.checks.length, 0);
    assert.match(r.notes.join(' '), /unverified/);
  }
});

// -- extraPathDirs ----------------------------------------------------------

test('detectEnvironment reports the directories it found outside PATH', async () => {
  const r = await detectEnvironment({ force: true, probe: () => null });

  assert.ok(Array.isArray(r.extraPathDirs), 'extraPathDirs must always be an array');

  const sep = process.platform === 'win32' ? ';' : ':';
  const onPath = new Set(
    String(process.env.PATH || process.env.Path || '')
      .split(sep)
      .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
      .filter(Boolean)
      .map((d) => (process.platform === 'win32' ? d.toLowerCase() : d)),
  );

  for (const dir of r.extraPathDirs) {
    assert.equal(typeof dir, 'string');
    assert.ok(dir.length > 0, 'no empty directory may be injected into PATH');
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    assert.ok(!onPath.has(key), `${dir} is already on PATH and must not be re-injected`);
  }
});

test('the extraPathDirs copy is detached from the cache', async () => {
  const first = await detectEnvironment({ force: true, probe: () => null });
  const before = first.extraPathDirs.length;
  first.extraPathDirs.push('C:\\poisoned');

  const second = await detectEnvironment({ probe: () => null });
  assert.equal(second.extraPathDirs.length, before);
  assert.ok(!second.extraPathDirs.includes('C:\\poisoned'));
});

// -- configured launchers ---------------------------------------------------
// A11: `pythonPath` and `cliHubPath` were accepted by the plugin config,
// documented in both READMEs — and read by nobody.

test('the configured pythonPath wins over the PATH scan', async () => {
  const r = await detectEnvironment({
    force: true,
    probe: () => null,
    pythonPath: process.execPath,
  });
  assert.equal(r.python.ok, true);
  assert.equal(r.python.path, process.execPath);

  // A typo in the config must not disable the probe outright.
  const typo = await detectEnvironment({
    force: true,
    probe: () => null,
    pythonPath: 'D:\\no\\such\\python.exe',
  });
  assert.equal(typo.python.ok, false);
});

test('the configured cliHubPath answers a cli-hub requirement', async () => {
  const requires = 'cli-hub';

  const missing = await probeRequirements({ requires }, { probe: () => null });
  assert.equal(missing.verdict, 'missing-deps');

  const satisfied = await probeRequirements(
    { requires },
    { env: { cliHubPath: process.execPath } },
  );
  assert.equal(satisfied.verdict, 'ready');
  assert.match(satisfied.notes.join(' '), /cli-hub/i);
});

