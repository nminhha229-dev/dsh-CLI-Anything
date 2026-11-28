/**
 * Registry data layer.
 *
 * Resolves the cli-hub registry with a fixed, non-reorderable precedence:
 *   1. fresh local cache      -> source: 'cache',   stale: false
 *   2. network (15 s/request) -> source: 'network', stale: false
 *   3. stale local cache      -> source: 'cache',   stale: true
 *   4. bundled snapshot       -> source: 'bundled', stale: true
 *
 * Failure policy: a failed network fetch, a failed cache read and a failed
 * cache write are all non-fatal. loadRegistry() never throws over them and
 * degrades to `{ clis: [], categories: [] }` when nothing at all is available.
 *
 * Runtime deps: node:fs, node:path, node:os only.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HARNESS_URL = 'https://hkuds.github.io/CLI-Anything/registry.json';
const PUBLIC_URL = 'https://hkuds.github.io/CLI-Anything/public_registry.json';

/** Cache slots in merge order: harness first, public second. Never reorder. */
const CACHE_SLOTS = [
  { file: 'registry_cache.json', url: HARNESS_URL, source: 'harness' },
  { file: 'public_registry_cache.json', url: PUBLIC_URL, source: 'public' },
];

const DEFAULT_TTL_MS = 3_600_000;
const FETCH_TIMEOUT_MS = 15_000;

// import.meta.dirname is Node >= 20.11; the URL fallback keeps older 20.x alive.
const MODULE_DIR =
  import.meta.dirname ??
  decodeURIComponent(
    new URL(import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, ''),
  );

const FALLBACK_FILE = path.join(MODULE_DIR, 'fallback-registry.json');

/* ------------------------------------------------------------------ utils */

function cacheDirOf(opts) {
  if (typeof opts.cacheDir === 'string' && opts.cacheDir) return opts.cacheDir;
  return path.join(os.homedir(), '.cli-hub');
}

function fallbackFileOf(opts) {
  if (typeof opts.fallbackPath === 'string' && opts.fallbackPath) return opts.fallbackPath;
  return FALLBACK_FILE;
}

function timeoutOf(opts) {
  const ms = Number(opts.timeoutMs);
  return Number.isFinite(ms) && ms > 0 ? ms : FETCH_TIMEOUT_MS;
}

/** Read + parse a JSON file. Any failure (missing, unreadable, malformed) -> null. */
async function readJsonFile(file) {
  try {
    const text = await fs.promises.readFile(file, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Pull the cli array out of any of the shapes in the wild:
 *   [...], { clis: [...] }, { data: { clis: [...] } }
 */
function extractClis(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.clis)) return payload.clis;
  if (payload.data && Array.isArray(payload.data.clis)) return payload.data.clis;
  return [];
}

/** Shallow-copy usable entries and stamp the registry side they came from. */
function tagEntries(clis, source) {
  return clis
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => ({ ...entry, _source: source }));
}

function deriveCategories(clis) {
  const seen = new Set();
  for (const entry of clis) {
    if (entry && typeof entry.category === 'string' && entry.category) {
      seen.add(entry.category);
    }
  }
  return [...seen].sort();
}

function buildResult(clis, source, stale, fetchedAt, perSource) {
  return {
    clis,
    categories: deriveCategories(clis),
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now(),
    stale,
    source,
    // Per-half provenance, e.g. {harness:'network', public:'cache(stale)'}.
    // Without it a half-empty catalogue still reports `source: network` and the
    // caller has no way to tell that a source silently dropped out.
    perSource: perSource ?? {},
  };
}

/* ------------------------------------------------------------------ cache */

/** Return every cache slot that exists on disk, with its parsed clis and age. */
async function readCaches(dir) {
  const out = [];
  for (const slot of CACHE_SLOTS) {
    const raw = await readJsonFile(path.join(dir, slot.file));
    if (!raw || typeof raw !== 'object') continue;
    const cachedAt = Number(raw._cached_at);
    out.push({
      ...slot, // keeps slot.file as the bare cache file name
      cachedAt: Number.isFinite(cachedAt) ? cachedAt : null, // epoch seconds
      clis: extractClis(raw.data),
    });
  }
  return out;
}

function cachesToClis(caches) {
  const clis = [];
  for (const slot of CACHE_SLOTS) {
    const hit = caches.find((cache) => cache.file === slot.file);
    if (hit) clis.push(...tagEntries(hit.clis, slot.source));
  }
  return clis;
}

/** Epoch ms of the oldest cache contributing to the result (0 if unknown). */
function cacheFetchedAt(caches) {
  const stamps = caches
    .map((cache) => cache.cachedAt)
    .filter((value) => Number.isFinite(value))
    .map((value) => value * 1000);
  return stamps.length > 0 ? Math.min(...stamps) : Date.now();
}

/** Best-effort cache write. A failure here must never bubble up. */
async function writeCacheFile(dir, slot, payload, clis) {
  // An empty list is not a catalogue: writing it would replace a good cache
  // file with "0 entries", which then outranks the bundled snapshot.
  if (!Array.isArray(clis) || clis.length === 0) return;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    const base =
      payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const body = {
      _cached_at: Date.now() / 1000, // epoch seconds, float — matches the contract
      data: { ...base, clis },
    };
    await fs.promises.writeFile(
      path.join(dir, slot.file),
      `${JSON.stringify(body, null, 2)}\n`,
      'utf8',
    );
  } catch {
    /* cache is an optimisation only */
  }
}

/* ---------------------------------------------------------------- network */

/**
 * Fetch one registry. Rejects on: no fetch impl, non-ok status, network error,
 * malformed body, or timeout. Never resolves without a cli array.
 */
async function fetchRegistry(url, fetchImpl, timeoutMs) {
  if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation');

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        controller?.abort();
      } catch {
        /* ignore */
      }
      reject(new Error(`registry fetch timed out after ${timeoutMs}ms: ${url}`));
    }, timeoutMs);
    // Deliberately NOT unref'd. This timer is the only thing keeping the
    // process alive while a fetch hangs: an unref'd timer lets the event loop
    // drain, and node:test then reports the pending promise as
    // `cancelledByParent` instead of letting the timeout fire. Observed on
    // Linux CI while passing on Windows (which had incidental handles open).
  });

  try {
    const response = await Promise.race([
      Promise.resolve(
        fetchImpl(url, {
          signal: controller ? controller.signal : undefined,
          headers: { accept: 'application/json' },
        }),
      ),
      timeout,
    ]);

    if (!response || typeof response !== 'object') throw new Error('empty response');
    if (response.ok === false) throw new Error(`HTTP ${response.status ?? 'error'}: ${url}`);

    let payload;
    if (typeof response.json === 'function') payload = await response.json();
    else if (typeof response.text === 'function') payload = JSON.parse(await response.text());
    else throw new Error(`response has no body: ${url}`);

    return { payload, clis: extractClis(payload) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ load */

/**
 * Load the merged cli registry.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.forceRefresh] skip the fresh-cache step
 * @param {number}  [opts.ttlMs]        cache freshness window (default 1 h)
 * @param {Function}[opts.fetchImpl]    fetch replacement (tests)
 * @param {string}  [opts.cacheDir]     cache directory override (tests)
 * @param {string}  [opts.fallbackPath] bundled snapshot override (tests)
 * @param {number}  [opts.timeoutMs]    per-request timeout override (tests)
 * @returns {Promise<{
 *   clis: object[],
 *   categories: string[],
 *   fetchedAt: number,
 *   stale: boolean,
 *   source: 'cache' | 'network' | 'bundled'
 * }>}
 */
export async function loadRegistry(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const ttlMs = Number.isFinite(Number(options.ttlMs))
    ? Number(options.ttlMs)
    : DEFAULT_TTL_MS;
  const dir = cacheDirOf(options);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = timeoutOf(options);
  const nowMs = Date.now();

  const caches = await readCaches(dir);
  const cachesWithData = caches.filter((cache) => cache.clis.length > 0);

  // 1. Fresh cache wins unless the caller demands a refresh.
  //
  // "Fresh" means every slot has DATA and none has aged out. Two bugs lived
  // here: `caches.every()` was satisfied by a single slot (so the missing half
  // was never fetched for a whole TTL), and a cache file that parsed to zero
  // entries counted as a hit — which is how a poisoned or upstream-errored
  // cache turned the whole registry into "0 entries" instead of falling
  // through to the bundled snapshot.
  if (!options.forceRefresh && cachesWithData.length > 0) {
    const allFresh = cachesWithData.length === CACHE_SLOTS.length
      && cachesWithData.every(
        (cache) => cache.cachedAt !== null && nowMs - cache.cachedAt * 1000 < ttlMs,
      );
    if (allFresh) {
      const perSource = {};
      for (const cache of cachesWithData) perSource[cache.source] = 'cache';
      return buildResult(cachesToClis(caches), 'cache', false, cacheFetchedAt(caches), perSource);
    }
  }

  // 2. Network, per half. The two halves are independent catalogues: one
  // failing must not delete the other's entries. Each slot falls back on its
  // own cache, and the result records what each half actually returned.
  const attempts = await Promise.all(
    CACHE_SLOTS.map(async (slot) => {
      try {
        const hit = await fetchRegistry(slot.url, fetchImpl, timeoutMs);
        return { slot, ok: true, ...hit };
      } catch (error) {
        return { slot, ok: false, error };
      }
    }),
  );

  const cacheByFile = new Map(caches.map((cache) => [cache.file, cache]));
  const clis = [];
  const perSource = {};
  let anyNetwork = false;
  let anyStale = false;

  for (const attempt of attempts) {
    const { slot } = attempt;
    // A 200 with `{"error": "rate limited"}` parses to zero clis — that is not
    // an answer, and treating it as one used to overwrite a good cache file
    // with an empty list.
    if (attempt.ok && attempt.clis.length > 0) {
      clis.push(...tagEntries(attempt.clis, slot.source));
      perSource[slot.source] = 'network';
      anyNetwork = true;
      continue;
    }
    const cached = cacheByFile.get(slot.file);
    if (cached && cached.clis.length > 0) {
      clis.push(...tagEntries(cached.clis, slot.source));
      perSource[slot.source] = 'cache(stale)';
      anyStale = true;
      continue;
    }
    perSource[slot.source] = 'unavailable';
    anyStale = true;
  }

  if (clis.length > 0) {
    if (anyNetwork) {
      // Refresh only the slots we actually fetched; best effort, never throws.
      await Promise.all(
        attempts
          .filter((a) => a.ok && a.clis.length > 0)
          .map((a) => writeCacheFile(dir, a.slot, a.payload, a.clis)),
      );
      return buildResult(clis, 'network', anyStale, Date.now(), perSource);
    }
    // 3. Stale cache of any age (the network never answered at all). The loop
    // above already built exactly this — walking the slots again produced the
    // same values and could only differ by returning nothing.
    return buildResult(clis, 'cache', anyStale, cacheFetchedAt(caches), perSource);
  }

  // 4. Bundled snapshot. The source tag is re-derived from the slot table
  // rather than trusted: the file is checked in, so a hand-edited `_source`
  // must not decide how source filtering behaves later.
  const bundled = await readJsonFile(fallbackFileOf(options));
  const bundledClis = extractClis(bundled).filter(
    (entry) => entry && typeof entry === 'object' && !Array.isArray(entry),
  );
  if (bundledClis.length > 0) {
    const retagged = bundledClis.map((entry) => ({
      ...entry,
      _source: entry._source === 'public' ? 'public' : 'harness',
    }));
    const builtAt = bundled && typeof bundled === 'object' ? Date.parse(bundled.builtAt) : NaN;
    return buildResult(retagged, 'bundled', true, Number.isFinite(builtAt) ? builtAt : Date.now(), {
      harness: 'bundled',
      public: retagged.some((entry) => entry._source === 'public') ? 'bundled' : 'unavailable',
    });
  }

  // Nothing at all: empty result, still no throw.
  return buildResult([], 'bundled', true, Date.now(), { harness: 'unavailable', public: 'unavailable' });
}

/* ---------------------------------------------------------------- helpers */

/**
 * Case-insensitive substring search over name / display_name / description /
 * category. An empty query returns a copy of the whole list.
 */
export function searchEntries(clis, query) {
  const list = Array.isArray(clis) ? clis : [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle) return list.slice();

  const fields = ['name', 'display_name', 'description', 'category'];
  return list.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    return fields.some(
      (field) =>
        typeof entry[field] === 'string' && entry[field].toLowerCase().includes(needle),
    );
  });
}

/**
 * Case-insensitive exact match on `name`. A harness entry wins over a public
 * entry with the same name. Returns null when nothing matches.
 */
export function findEntry(clis, name) {
  const list = Array.isArray(clis) ? clis : [];
  const needle = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!needle) return null;

  let fallback = null;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') continue;
    if (entry.name.toLowerCase() !== needle) continue;
    if (entry._source === 'harness') return entry;
    if (!fallback) fallback = entry;
  }
  return fallback;
}
