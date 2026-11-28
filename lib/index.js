/**
 * dsh-cli-anything — entry point.
 *
 * DSH loads this through cordis.patch.yml, which inserts an entry whose `name`
 * points at this package. `apply()` runs once at plugin activation; whatever it
 * returns is treated as a disposer.
 *
 * Design rule for this file: it only wires. All behaviour lives in
 * registry.js / detect.js / runner.js / tools.js.
 */

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadRegistry, searchEntries, findEntry } from './registry.js';
import { detectEnvironment, probeRequirements } from './detect.js';
import { run, whichSync } from './runner.js';
import { registerTools } from './tools.js';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export const name = 'dsh-cli-anything';

/**
 * Cordis refuses `ctx.tools` unless the plugin declares it. Without this the
 * entry fails to activate with:
 *   cannot get property "tools" without inject
 * `tools` is the only service this plugin touches.
 */
export const inject = ['tools'];

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * DSH discovers skills through providers and never looks inside a package, so
 * a SKILL.md that merely ships here is inert. The user-level root that every
 * filesystem provider scans by default is `<dshHome>/skills`, so mirror the
 * file there.
 *
 * Copying is not free: the target is a file the user is expected to read, and
 * may edit. "Write only when the text differs" protects nothing — the shipped
 * copy always differs after an upgrade, so every edit was clobbered. What is
 * written next to it instead is the hash of what we last published: the target
 * is only overwritten while it still IS that copy. An edit makes it ours no
 * longer, and we leave it alone (and say so in the log).
 *
 * Failure is logged and swallowed: a missing skill is a smaller problem than a
 * plugin that refuses to load.
 */
async function publishSkill(log) {
  try {
    const dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh');
    const source = path.join(HERE, '..', 'skills', 'cli-anything', 'SKILL.md');
    const dir = path.join(dshHome, 'skills', 'cli-anything');
    const target = path.join(dir, 'SKILL.md');
    const marker = path.join(dir, '.published.json');

    let body;
    try {
      body = await readFile(source, 'utf8');
    } catch {
      return; // Not shipped (e.g. a pruned install) — nothing to publish.
    }

    let current = null;
    try {
      current = await readFile(target, 'utf8');
    } catch {
      // Absent, which is the normal first run.
    }

    let publishedSha = null;
    try {
      publishedSha = JSON.parse(await readFile(marker, 'utf8'))?.sha ?? null;
    } catch {
      publishedSha = null;
    }

    if (current !== null && current === body) return; // already up to date

    if (current !== null && (publishedSha === null || sha256(current) !== publishedSha)) {
      log?.info?.(`kept the edited skill at ${target} — it no longer matches the published copy, so it was left alone`);
      return;
    }

    await mkdir(dir, { recursive: true });
    await writeFile(target, body, 'utf8');
    await writeFile(
      marker,
      `${JSON.stringify({ sha: sha256(body), at: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    );
    log?.info?.(`${current === null ? 'published' : 'updated'} skill at ${target}`);
  } catch (error) {
    log?.warn?.(`could not publish the skill: ${error?.message ?? error}`);
  }
}

const DEFAULTS = {
  cliHubPath: '',
  pythonPath: '',
  registryTtlMs: 3_600_000,
  defaultTimeoutMs: 120_000,
  maxOutputBytes: 16_384,
};

function resolveConfig(raw) {
  const cfg = { ...DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(DEFAULTS)) {
      if (raw[key] !== undefined && raw[key] !== null) cfg[key] = raw[key];
    }
  }
  // Coerce the numeric knobs once, here, so downstream code never has to.
  cfg.registryTtlMs = Number(cfg.registryTtlMs) > 0 ? Number(cfg.registryTtlMs) : DEFAULTS.registryTtlMs;
  cfg.defaultTimeoutMs = Number(cfg.defaultTimeoutMs) > 0 ? Number(cfg.defaultTimeoutMs) : DEFAULTS.defaultTimeoutMs;
  cfg.maxOutputBytes = Number(cfg.maxOutputBytes) > 0 ? Number(cfg.maxOutputBytes) : DEFAULTS.maxOutputBytes;
  return cfg;
}

/**
 * @param {object} ctx     cordis/DSH plugin context
 * @param {object} [config] from cordis.patch.yml
 * @returns {Function} dispose
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config);
  const log = typeof ctx?.logger === 'function' ? ctx.logger('dsh-cli-anything') : ctx?.logger ?? null;

  const api = {
    config: cfg,
    loadRegistry: (opts = {}) => loadRegistry({ ttlMs: cfg.registryTtlMs, ...opts }),
    detectEnvironment: (opts = {}) => detectEnvironment({ pythonPath: cfg.pythonPath, ...opts }),
    probeRequirements: (entry) => probeRequirements(entry, { env: { cliHubPath: cfg.cliHubPath } }),
    searchEntries,
    findEntry,
    run,
    whichSync,
  };

  let disposers = [];
  try {
    disposers = registerTools(ctx, api);
  } catch (error) {
    // A plugin that throws during apply() is usually dropped silently by the
    // host, which makes this class of failure very hard to see. Log it loudly,
    // then rethrow so the bundle patch shows the error in the profile log.
    log?.error?.(`failed to register tools: ${error?.message ?? error}`);
    throw error;
  }

  log?.info?.(`registered ${disposers.length} tool(s)`);

  // Deliberately not awaited: `apply` stays synchronous so the host gets its
  // disposer immediately, and publishing the skill is idempotent — it lands a
  // beat later or not at all, either way the tools are already live.
  publishSkill(log).catch(() => {});

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch (error) {
        log?.warn?.(`tool disposer threw: ${error?.message ?? error}`);
      }
    }
    disposers = [];
  };
}
