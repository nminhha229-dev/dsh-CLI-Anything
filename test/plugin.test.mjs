/**
 * Activation tests: what `apply()` does to the user's skill directory.
 *
 * The published SKILL.md is a file the user is meant to read and may edit, so
 * activation must tell "our copy" from "their copy". The plugin writes the hash
 * of what it published next to the file and only overwrites while the target
 * still matches it — a plain "write if the text differs" clobbered every edit
 * on the next plugin upgrade.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { apply } from '../lib/index.js';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const SHIPPED = path.join(import.meta.dirname, '..', 'skills', 'cli-anything', 'SKILL.md');

function fakeCtx() {
  const tools = new Map();
  const notes = [];
  const log = {
    info: (m) => notes.push(['info', String(m)]),
    warn: (m) => notes.push(['warn', String(m)]),
    error: (m) => notes.push(['error', String(m)]),
  };
  return {
    ctx: {
      tools: {
        register: (def) => {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        },
      },
      logger: () => log,
    },
    notes,
  };
}

async function withDshHome(t) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-cli-any-home-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return { dir, target: path.join(dir, 'skills', 'cli-anything', 'SKILL.md') };
}

/** publishSkill is fire-and-forget: apply() must stay synchronous. */
async function settle(file, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await fs.promises.readFile(file, 'utf8');
    } catch {
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}

/** Wait until `predicate` holds, or give up (the publish is not awaited). */
async function waitFor(predicate, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('activation publishes the skill into DSH_HOME', async (t) => {
  const { target } = await withDshHome(t);
  const { ctx } = fakeCtx();

  const dispose = apply(ctx, {});
  assert.equal(typeof dispose, 'function', 'apply must return its disposer synchronously');

  const published = await settle(target);
  assert.equal(published, await fs.promises.readFile(SHIPPED, 'utf8'));
  dispose();
});

test('activation leaves an edited skill alone', async (t) => {
  const { target } = await withDshHome(t);
  const { ctx, notes } = fakeCtx();

  apply(ctx, {});
  assert.ok(await settle(target), 'the first run publishes');

  const edited = 'my own notes\n';
  await fs.promises.writeFile(target, edited, 'utf8');

  const { ctx: ctx2 } = fakeCtx();
  const dispose = apply(ctx2, {});
  // Give the second, unawaited publish every chance to overwrite it.
  await new Promise((r) => setTimeout(r, 200));
  dispose();

  assert.equal(await fs.promises.readFile(target, 'utf8'), edited);
  assert.equal(
    notes.filter(([level]) => level === 'warn').length,
    0,
    'skipping an edited file is not a warning',
  );
});

test('activation still republishes a copy the user never touched', async (t) => {
  const { dir, target } = await withDshHome(t);
  const file = path.join(dir, 'skills', 'cli-anything', 'SKILL.md');

  // The target holds exactly what a previous version published, and the marker
  // says so — that copy belongs to us, so an upgrade replaces it.
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, 'previous published copy\n', 'utf8');
  await fs.promises.writeFile(
    path.join(dir, 'skills', 'cli-anything', '.published.json'),
    JSON.stringify({ sha: sha256('previous published copy\n') }),
    'utf8',
  );

  const { ctx } = fakeCtx();
  const dispose = apply(ctx, {});
  const shipped = await fs.promises.readFile(SHIPPED, 'utf8');
  const replaced = await waitFor(async () => {
    try {
      return (await fs.promises.readFile(target, 'utf8')) === shipped;
    } catch {
      return false;
    }
  });
  dispose();

  assert.ok(replaced, 'a copy that still matches the marker may be overwritten');
});
