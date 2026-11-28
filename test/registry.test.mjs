import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import { loadRegistry, searchEntries, findEntry } from '../lib/registry.js';

const HARNESS_URL = 'https://hkuds.github.io/CLI-Anything/registry.json';
const PUBLIC_URL = 'https://hkuds.github.io/CLI-Anything/public_registry.json';

const HARNESS_CACHE = 'registry_cache.json';
const PUBLIC_CACHE = 'public_registry_cache.json';

/* --------------------------------------------------------------- fixtures */

function entry(name, extra = {}) {
  return {
    name,
    display_name: name.toUpperCase(),
    version: '1.0.0',
    description: `${name} harness`,
    requires: null,
    homepage: null,
    source_url: null,
    install_cmd: `pip install cli-anything-${name}`,
    entry_point: `cli-anything-${name}`,
    skill_md: null,
    category: 'devops',
    contributors: [],
    ...extra,
  };
}

async function makeDir(t) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cli-hub-registry-'));
  t.after(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

async function writeCacheFile(dir, file, clis, cachedAtSec = Date.now() / 1000) {
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(
    path.join(dir, file),
    JSON.stringify({ _cached_at: cachedAtSec, data: { clis } }),
    'utf8',
  );
}

/**
 * fetch stub: url -> array of clis | full payload | 'http500'
 * Missing urls throw (network down). Tracks calls.
 */
function stubFetch(map = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const value = map[url];
    if (value === undefined) throw new Error(`offline: ${url}`);
    if (value === 'http500') {
      return { ok: false, status: 500, json: async () => ({}) };
    }
    const payload = Array.isArray(value) ? { clis: value } : value;
    return { ok: true, status: 200, json: async () => payload };
  };
  impl.calls = calls;
  return impl;
}

const offline = () => stubFetch({});

/* --------------------------------------------------------- resolution order */

test('fresh cache short-circuits the network', async (t) => {
  const dir = await makeDir(t);
  const nowSec = Math.floor(Date.now() / 1000);
  await writeCacheFile(dir, HARNESS_CACHE, [
    entry('h1'),
    entry('h2', { category: 'web' }),
  ], nowSec - 10);
  await writeCacheFile(dir, PUBLIC_CACHE, [
    entry('p1', { category: 'ai' }),
  ], nowSec - 5);

  const fetchImpl = offline();
  const reg = await loadRegistry({ cacheDir: dir, fetchImpl });

  assert.equal(reg.source, 'cache');
  assert.equal(reg.stale, false);
  assert.deepEqual(reg.clis.map((c) => c.name), ['h1', 'h2', 'p1']);
  assert.deepEqual(reg.clis.map((c) => c._source), ['harness', 'harness', 'public']);
  assert.deepEqual(reg.categories, ['ai', 'devops', 'web']);
  assert.equal(reg.fetchedAt, (nowSec - 10) * 1000); // oldest contributing stamp
  assert.deepEqual(fetchImpl.calls, []); // cache means zero network
});

test('merge keeps harness first, public second, and never dedupes', async (t) => {
  const dir = await makeDir(t);
  const nowSec = Date.now() / 1000;
  await writeCacheFile(dir, HARNESS_CACHE, [entry('dup'), entry('only-harness')], nowSec);
  await writeCacheFile(dir, PUBLIC_CACHE, [entry('dup'), entry('only-public')], nowSec);

  const reg = await loadRegistry({ cacheDir: dir, fetchImpl: offline() });

  assert.deepEqual(
    reg.clis.map((c) => `${c._source}:${c.name}`),
    ['harness:dup', 'harness:only-harness', 'public:dup', 'public:only-public'],
  );
});

test('stale cache triggers a network refresh and rewrites the cache', async (t) => {
  const dir = await makeDir(t);
  const oldSec = Math.floor(Date.now() / 1000) - 7200; // 2 h old, ttl is 1 h
  await writeCacheFile(dir, HARNESS_CACHE, [entry('old-harness')], oldSec);
  await writeCacheFile(dir, PUBLIC_CACHE, [entry('old-public')], oldSec);

  const fetchImpl = stubFetch({
    [HARNESS_URL]: [entry('new-harness')],
    [PUBLIC_URL]: [entry('new-public')],
  });
  const reg = await loadRegistry({ cacheDir: dir, fetchImpl });

  assert.equal(reg.source, 'network');
  assert.equal(reg.stale, false);
  assert.deepEqual(reg.clis.map((c) => c.name), ['new-harness', 'new-public']);
  assert.deepEqual(reg.clis.map((c) => c._source), ['harness', 'public']);

  const written = JSON.parse(
    await fs.promises.readFile(path.join(dir, HARNESS_CACHE), 'utf8'),
  );
  assert.ok(written._cached_at > Date.now() / 1000 - 60, 'cache stamp is fresh (epoch seconds)');
  assert.deepEqual(written.data.clis.map((c) => c.name), ['new-harness']);

  // The rewritten cache is now fresh: offline call must serve it from disk.
  const second = await loadRegistry({ cacheDir: dir, fetchImpl: offline() });
  assert.equal(second.source, 'cache');
  assert.equal(second.stale, false);
  assert.deepEqual(second.clis.map((c) => c.name), ['new-harness', 'new-public']);
});

test('forceRefresh bypasses a fresh cache', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached')], Date.now() / 1000);

  const fetchImpl = stubFetch({ [HARNESS_URL]: [entry('fresh-from-net')] });
  const reg = await loadRegistry({ cacheDir: dir, fetchImpl, forceRefresh: true });

  assert.equal(reg.source, 'network');
  assert.deepEqual(reg.clis.map((c) => c.name), ['fresh-from-net']);
  assert.equal(fetchImpl.calls.length, 2);
});

test('ttlMs is honoured', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached')], Date.now() / 1000 - 30);

  // Window of 10 s: the 30 s old cache is stale already.
  const reg = await loadRegistry({
    cacheDir: dir,
    fetchImpl: offline(),
    ttlMs: 10_000,
  });
  assert.equal(reg.source, 'cache');
  assert.equal(reg.stale, true);
});

test('network failure falls back to stale cache and never throws', async (t) => {
  const dir = await makeDir(t);
  const oldSec = Math.floor(Date.now() / 1000) - 86_400;
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached-h')], oldSec);
  await writeCacheFile(dir, PUBLIC_CACHE, [entry('cached-p')], oldSec);

  const reg = await loadRegistry({ cacheDir: dir, fetchImpl: offline() });

  assert.equal(reg.source, 'cache');
  assert.equal(reg.stale, true);
  assert.deepEqual(reg.clis.map((c) => c.name), ['cached-h', 'cached-p']);
  assert.equal(reg.fetchedAt, oldSec * 1000);
});

test('an HTTP error counts as a failed fetch', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached')], Date.now() / 1000 - 999_999);

  const reg = await loadRegistry({
    cacheDir: dir,
    fetchImpl: stubFetch({ [HARNESS_URL]: 'http500', [PUBLIC_URL]: 'http500' }),
  });

  assert.equal(reg.source, 'cache');
  assert.equal(reg.stale, true);
  assert.deepEqual(reg.clis.map((c) => c.name), ['cached']);
});

test('a partial network success keeps the failed half from its own stale cache', async (t) => {
  const dir = await makeDir(t);
  const oldSec = Math.floor(Date.now() / 1000) - 999_999;
  await writeCacheFile(dir, HARNESS_CACHE, [entry('old-harness')], oldSec);

  const reg = await loadRegistry({
    cacheDir: dir,
    fetchImpl: stubFetch({ [PUBLIC_URL]: [entry('net-public')] }),
  });

  assert.equal(reg.source, 'network');
  // The harness half failed, so it contributes its stale cache instead of
  // vanishing. Losing it would silently halve the catalogue.
  assert.equal(reg.stale, true);
  assert.deepEqual(reg.clis.map((c) => `${c._source}:${c.name}`), [
    'harness:old-harness',
    'public:net-public',
  ]);
  assert.deepEqual(reg.perSource, {
    harness: 'cache(stale)',
    public: 'network',
  });

  // Only the successful side is refreshed; the harness cache keeps its old stamp.
  const harnessCache = JSON.parse(
    await fs.promises.readFile(path.join(dir, HARNESS_CACHE), 'utf8'),
  );
  assert.equal(harnessCache._cached_at, oldSec);
  const publicCache = JSON.parse(
    await fs.promises.readFile(path.join(dir, PUBLIC_CACHE), 'utf8'),
  );
  assert.deepEqual(publicCache.data.clis.map((c) => c.name), ['net-public']);
});

test('a hung fetch times out instead of hanging the caller', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached')], Date.now() / 1000 - 999_999);

  const started = Date.now();
  const reg = await loadRegistry({
    cacheDir: dir,
    fetchImpl: () => new Promise(() => {}), // never settles
    timeoutMs: 50,
  });

  assert.ok(Date.now() - started < 5000, 'bounded by the timeout');
  assert.equal(reg.source, 'cache');
  assert.equal(reg.stale, true);
});

// The test above only passes on a machine that happens to have other handles
// open (watching a directory, a warm fs pool, ...). On a bare Linux runner the
// timeout timer can be the *only* thing keeping the loop alive — and if it is
// unref'd the process dies with exit 13 while the promise is still pending,
// which node:test reports as `cancelledByParent` and every later test in the
// file inherits. Run the same scenario in a deliberately empty child process so
// this regression can never hide behind ambient handles again.
test('a hung fetch is bounded even when the timeout is the only live handle', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached')], Date.now() / 1000 - 999_999);

  const libUrl = new URL('../lib/registry.js', import.meta.url).href;
  const script = `
    import { loadRegistry } from ${JSON.stringify(libUrl)};
    const t0 = Date.now();
    const reg = await loadRegistry({
      cacheDir: ${JSON.stringify(dir)},
      fetchImpl: () => new Promise(() => {}),
      timeoutMs: 50,
    });
    process.stdout.write(JSON.stringify({ ms: Date.now() - t0, source: reg.source, stale: reg.stale }));
  `;

  let out;
  try {
    out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    assert.fail(
      `child process did not survive a hung fetch: exit=${err.status ?? 'killed'} ` +
        `stderr=${String(err.stderr ?? '').trim().slice(0, 400)}`,
    );
  }

  const res = JSON.parse(out);
  assert.equal(res.source, 'cache', 'falls back to the stale cache');
  assert.equal(res.stale, true);
  assert.ok(res.ms >= 40, `the timeout must actually fire, waited ${res.ms}ms`);
  assert.ok(res.ms < 25_000, `the timeout must be bounded, waited ${res.ms}ms`);
});

test('bundled snapshot is the last resort and keeps builtAt as fetchedAt', async (t) => {
  const dir = await makeDir(t);
  const fallbackPath = path.join(dir, 'fallback-registry.json');
  const builtAt = '2024-01-02T03:04:05.000Z';
  await fs.promises.writeFile(
    fallbackPath,
    JSON.stringify({
      clis: [entry('bundled-a', { _source: 'harness' }), entry('bundled-b', { _source: 'public' })],
      builtAt,
    }),
    'utf8',
  );

  const reg = await loadRegistry({
    cacheDir: path.join(dir, 'no-cache-here'),
    fallbackPath,
    fetchImpl: offline(),
  });

  assert.equal(reg.source, 'bundled');
  assert.equal(reg.stale, true);
  assert.deepEqual(reg.clis.map((c) => c.name), ['bundled-a', 'bundled-b']);
  assert.deepEqual(reg.clis.map((c) => c._source), ['harness', 'public']);
  assert.equal(reg.fetchedAt, Date.parse(builtAt));
});

test('nothing available at all returns an empty result without throwing', async (t) => {
  const dir = await makeDir(t);

  const reg = await loadRegistry({
    cacheDir: path.join(dir, 'missing', 'nested'),
    fallbackPath: path.join(dir, 'absent.json'),
    fetchImpl: offline(),
  });

  assert.deepEqual(reg.clis, []);
  assert.deepEqual(reg.categories, []);
  assert.equal(reg.stale, true);
  assert.ok(Number.isFinite(reg.fetchedAt));
});

test('a corrupt cache file is ignored, not fatal', async (t) => {
  const dir = await makeDir(t);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, HARNESS_CACHE), '{not json', 'utf8');

  const reg = await loadRegistry({
    cacheDir: dir,
    fallbackPath: path.join(dir, 'absent.json'),
    fetchImpl: offline(),
  });

  assert.deepEqual(reg.clis, []);
  assert.equal(reg.stale, true);
});

test('an unwritable cache directory does not break a network load', async (t) => {
  const dir = await makeDir(t);
  const blocker = path.join(dir, 'blocker');
  await fs.promises.writeFile(blocker, 'not a directory', 'utf8');

  const reg = await loadRegistry({
    cacheDir: path.join(blocker, 'nested'), // mkdir will fail here
    fetchImpl: stubFetch({ [HARNESS_URL]: [entry('net-only')] }),
  });

  assert.equal(reg.source, 'network');
  assert.deepEqual(reg.clis.map((c) => c.name), ['net-only']);
});

/* ------------------------------------------------------------- search / find */

test('searchEntries matches name/display_name/description/category, case-insensitively', () => {
  const clis = [
    entry('mermaid', { display_name: 'Mermaid', description: 'Diagram rendering', category: 'diagrams' }),
    entry('ffmpeg', { display_name: 'FFmpeg', description: 'Audio and video', category: 'audio' }),
    entry('notes', { display_name: 'Notes', description: 'Mermaid-free text', category: 'writing' }),
  ];

  assert.deepEqual(searchEntries(clis, 'MERM').map((c) => c.name), ['mermaid', 'notes']);
  assert.deepEqual(searchEntries(clis, 'audio').map((c) => c.name), ['ffmpeg']);
  assert.deepEqual(searchEntries(clis, 'ffmpeg').map((c) => c.name), ['ffmpeg']);
  assert.deepEqual(searchEntries(clis, 'diagrams').map((c) => c.name), ['mermaid']);
  assert.deepEqual(searchEntries(clis, 'nothing-here'), []);
});

test('searchEntries tolerates junk input and copies on empty query', () => {
  const clis = [entry('a')];
  const all = searchEntries(clis, '');
  assert.deepEqual(all, clis);
  assert.notEqual(all, clis); // a copy, not the same array
  assert.deepEqual(searchEntries(null, 'a'), []);
  assert.deepEqual(searchEntries([null, 42, 'x', entry('a')], 'a').map((c) => c.name), ['a']);
});

test('findEntry is an exact case-insensitive match and harness wins', () => {
  const clis = [
    entry('dup', { _source: 'public' }),
    entry('dup', { _source: 'harness' }),
    entry('other', { _source: 'harness' }),
  ];

  assert.equal(findEntry(clis, 'DUP')._source, 'harness');
  assert.equal(findEntry(clis, 'other')._source, 'harness');
  assert.equal(findEntry(clis, 'du'), null); // exact only, no prefix matching
  assert.equal(findEntry(clis, ''), null);
  assert.equal(findEntry(null, 'dup'), null);
  assert.equal(findEntry(clis, 'missing'), null);
});

test('findEntry falls back to a public entry when no harness one exists', () => {
  const clis = [entry('solo', { _source: 'public' })];
  assert.equal(findEntry(clis, 'Solo').name, 'solo');
});

/* ---------------------------------------------- cache gating (A7 / A9 / A8) */

test('a fresh cache that parses to zero entries is not a hit', async (t) => {
  const dir = await makeDir(t);
  const nowSec = Math.floor(Date.now() / 1000);
  // Both slots exist, both are fresh, both contain nothing. `caches.length > 0`
  // used to satisfy the fresh-cache gate, so the whole registry answered "0
  // entries" and the bundled snapshot was never reached.
  await writeCacheFile(dir, HARNESS_CACHE, [], nowSec);
  await writeCacheFile(dir, PUBLIC_CACHE, [], nowSec);

  const fallbackPath = path.join(dir, 'fallback-registry.json');
  await fs.promises.writeFile(
    fallbackPath,
    JSON.stringify({ clis: [entry('bundled-a', { _source: 'harness' })] }),
    'utf8',
  );

  const reg = await loadRegistry({ cacheDir: dir, fallbackPath, fetchImpl: offline() });

  assert.equal(reg.source, 'bundled');
  assert.deepEqual(reg.clis.map((c) => c.name), ['bundled-a']);
});

test('one fresh slot does not make the whole cache count as fresh', async (t) => {
  const dir = await makeDir(t);
  await writeCacheFile(dir, HARNESS_CACHE, [entry('cached-harness')], Math.floor(Date.now() / 1000));

  const fetchImpl = stubFetch({ [PUBLIC_URL]: [entry('net-public')] });
  const reg = await loadRegistry({ cacheDir: dir, fetchImpl });

  // The harness half was fresh but the public half had no cache at all —
  // `caches.every()` was satisfied by a single element, so the missing half
  // went unfetched for a whole TTL.
  assert.ok(fetchImpl.calls.includes(PUBLIC_URL), 'the missing half must be fetched');
  assert.equal(reg.source, 'network');
  assert.deepEqual(reg.perSource, { harness: 'cache(stale)', public: 'network' });
  assert.deepEqual(reg.clis.map((c) => c.name).sort(), ['cached-harness', 'net-public']);
});

test('an empty upstream response does not overwrite a good cache file', async (t) => {
  const dir = await makeDir(t);
  const oldSec = Math.floor(Date.now() / 1000) - 999_999;
  await writeCacheFile(dir, HARNESS_CACHE, [entry('good-harness')], oldSec);
  await writeCacheFile(dir, PUBLIC_CACHE, [entry('good-public')], oldSec);

  // 200 OK with a body that carries no `clis` — {"error":"rate limited"} is the
  // shape the upstream returns under load. extractClis gives [], which used to
  // count as a successful fetch and was written over the cache.
  const reg = await loadRegistry({
    cacheDir: dir,
    fetchImpl: stubFetch({
      [HARNESS_URL]: { error: 'rate limited' },
      [PUBLIC_URL]: { error: 'rate limited' },
    }),
  });

  assert.equal(reg.source, 'cache');
  assert.deepEqual(reg.clis.map((c) => c.name).sort(), ['good-harness', 'good-public']);
  assert.deepEqual(reg.perSource, { harness: 'cache(stale)', public: 'cache(stale)' });

  const cache = JSON.parse(await fs.promises.readFile(path.join(dir, HARNESS_CACHE), 'utf8'));
  assert.deepEqual(cache.data.clis.map((c) => c.name), ['good-harness']);
  assert.equal(cache._cached_at, oldSec, 'the untouched cache keeps its stamp');
});

test('perSource names every slot, including the halves that produced nothing', async (t) => {
  const dir = await makeDir(t);

  const reg = await loadRegistry({
    cacheDir: path.join(dir, 'no-cache'),
    fallbackPath: path.join(dir, 'absent.json'),
    fetchImpl: offline(),
  });

  assert.deepEqual(reg.perSource, { harness: 'unavailable', public: 'unavailable' });
  assert.equal(reg.stale, true);
  assert.deepEqual(reg.clis, []);
});

/* ------------------------------------------------------------------ exports */

test('module exports exactly the three contract functions', async () => {
  const mod = await import('../lib/registry.js');
  assert.equal(typeof mod.loadRegistry, 'function');
  assert.equal(typeof mod.searchEntries, 'function');
  assert.equal(typeof mod.findEntry, 'function');
});
