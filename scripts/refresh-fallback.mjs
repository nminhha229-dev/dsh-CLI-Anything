#!/usr/bin/env node
/**
 * Refresh lib/fallback-registry.json from the live registries.
 *
 * The snapshot is the plugin's last resort: it is used only when the network
 * and the local cache are both gone. That makes it exactly the file that rots
 * unnoticed — a frozen snapshot slowly becomes a catalogue of CLIs that no
 * longer exist while hiding the ones that do. So it needs a clock.
 *
 * Usage:
 *   node scripts/refresh-fallback.mjs           write the file
 *   node scripts/refresh-fallback.mjs --check   exit 1 if it is out of date
 *
 * The schedule lives in .github/workflows/refresh-fallback.yml. Nothing here is
 * imported by the plugin at runtime; this file never ships.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TARGET = path.join(HERE, '..', 'lib', 'fallback-registry.json');

const SLOTS = [
  { url: 'https://hkuds.github.io/CLI-Anything/registry.json', source: 'harness' },
  { url: 'https://hkuds.github.io/CLI-Anything/public_registry.json', source: 'public' },
];

const checkOnly = process.argv.includes('--check');

/** Same three shapes lib/registry.js accepts: [...], {clis}, {data:{clis}}. */
function extractClis(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.clis)) return payload.clis;
  if (payload.data && Array.isArray(payload.data.clis)) return payload.data.clis;
  return [];
}

async function fetchSlot(slot) {
  const response = await fetch(slot.url, {
    headers: { accept: 'application/json', 'user-agent': 'dsh-cli-anything/refresh' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${slot.url} -> HTTP ${response.status}`);
  const payload = await response.json();
  const entries = extractClis(payload).filter(
    (entry) => entry && typeof entry === 'object' && !Array.isArray(entry),
  );
  return entries.map((entry) => ({ ...entry, _source: slot.source }));
}

const results = await Promise.allSettled(SLOTS.map(fetchSlot));

const clis = [];
const ok = [];
for (let i = 0; i < SLOTS.length; i += 1) {
  const result = results[i];
  if (result.status === 'fulfilled') {
    clis.push(...result.value);
    ok.push(`${SLOTS[i].source}=${result.value.length}`);
  } else {
    console.error(`! ${SLOTS[i].source}: ${result.reason?.message ?? result.reason}`);
  }
}

// A half-fetched snapshot is worse than the one already checked in: it would
// silently drop a whole half of the catalogue. Refuse to write in that case.
if (ok.length !== SLOTS.length) {
  console.error(`\nrefusing to write: only ${ok.length}/${SLOTS.length} sources answered (${ok.join(' ')})`);
  process.exit(1);
}

const next = `${JSON.stringify({ builtAt: new Date().toISOString(), clis }, null, 2)}\n`;

let current = '';
try {
  current = await readFile(TARGET, 'utf8');
} catch {
  // Absent is the same as out of date.
}

// Compare the *entries*, not the file: `builtAt` is the wall clock, so a
// byte-equality test can never pass and would fail the schedule on every run.
function entriesOf(text) {
  try {
    const list = extractClis(JSON.parse(text));
    return JSON.stringify(
      list.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)),
    );
  } catch {
    return null;
  }
}

const same = entriesOf(current) === JSON.stringify(clis);

if (same && !checkOnly) {
  console.log(`up to date: ${clis.length} entries (${ok.join(' ')})`);
  process.exit(0);
}

if (checkOnly) {
  if (same) {
    console.log(`up to date: ${clis.length} entries (${ok.join(' ')})`);
    process.exit(0);
  }
  console.error(`out of date: ${path.relative(process.cwd(), TARGET)} (${clis.length} fresh entries, ${ok.join(' ')})`);
  process.exit(1);
}

await writeFile(TARGET, next, 'utf8');
console.log(`wrote ${clis.length} entries to ${path.relative(process.cwd(), TARGET)} (${ok.join(' ')})`);
