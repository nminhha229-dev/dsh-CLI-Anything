// Environment probing layer.
// Contract: ARCHITECTURE.md -> "lib/detect.js".
//
// Rules, do not relax:
//   - every probe failure is ok:false, never a throw;
//   - Windows extra scan dirs (%LOCALAPPDATA%\Programs\Python\*, %APPDATA%\Python\*\Scripts)
//     are part of the default resolver;
//   - result cached in-module for 60 s, opts.force re-probes;
//   - probeRequirements never guesses "ready" for something it cannot parse.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { run, whichSync } from './runner.js';

const CACHE_TTL_MS = 60_000;
const VERSION_TIMEOUT_MS = 8_000;
const TCP_TIMEOUT_MS = 1_500;
const VERSION_MAX_CHARS = 120;

// key: 'default' or the injected probe function itself -> { at, value }
const cache = new Map();

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * Effective executable search path: PATH plus the platform extras.
 * @returns {string[]}
 */
function searchDirs(platform) {
  const dirs = [];
  const seen = new Set();
  const add = (d) => {
    if (!d) return;
    const clean = String(d).trim().replace(/^"(.*)"$/, '$1');
    if (!clean) return;
    const key = platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };

  const sep = platform === 'win32' ? ';' : ':';
  for (const p of String(process.env.PATH || '').split(sep)) add(p);

  if (platform === 'win32') {
    const home = os.homedir();
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

    const localPython = path.join(localAppData, 'Programs', 'Python');
    add(localPython);
    for (const ver of safeReaddir(localPython)) {
      add(path.join(localPython, ver));
      add(path.join(localPython, ver, 'Scripts'));
    }

    for (const root of [path.join(appData, 'Python'), path.join(home, 'AppData', 'Roaming', 'Python')]) {
      add(root);
      for (const ver of safeReaddir(root)) {
        add(path.join(root, ver));
        add(path.join(root, ver, 'Scripts'));
      }
    }

    // Git installers (and GitHub Desktop, which bundles its own copy) land in
    // directories that are NOT added to PATH. A pip install from git+https
    // fails with "Cannot find command 'git'" unless we look here too — and the
    // child pip process needs the same directory, which is why the resolved
    // extras are reported back as `extraPathDirs`.
    for (const base of [
      process.env.ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      localAppData,
      home,
    ]) {
      add(path.join(base, 'Git', 'cmd'));
      add(path.join(base, 'Git', 'bin'));
    }
    add(path.join(localAppData, 'Programs', 'Git', 'cmd'));
    add(path.join(localAppData, 'Programs', 'Git', 'bin'));
    const ghDesktop = path.join(localAppData, 'GitHubDesktop');
    for (const ver of safeReaddir(ghDesktop)) {
      add(path.join(ghDesktop, ver, 'resources', 'app', 'git', 'cmd'));
    }
  }

  return dirs;
}

/**
 * Which of the search dirs were NOT already on PATH?
 * Those are the ones a child process needs injected to see the same tools we do.
 */
function extraDirsBeyondPath(platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const fromPath = new Set(
    String(process.env.PATH || '')
      .split(sep)
      .map((d) => String(d).trim().replace(/^"(.*)"$/, '$1'))
      .filter(Boolean)
      .map((d) => (platform === 'win32' ? d.toLowerCase() : d)),
  );
  const all = searchDirs(platform);
  const extras = [];
  const seen = new Set();
  for (const d of all) {
    const key = platform === 'win32' ? d.toLowerCase() : d;
    if (fromPath.has(key) || seen.has(key)) continue;
    seen.add(key);
    extras.push(d);
  }
  return extras;
}

function cloneResult(r) {
  return {
    platform: r.platform,
    python: { ...r.python },
    pip: { ...r.pip },
    git: { ...r.git },
    cliHub: { ...r.cliHub },
    pathEntries: [...r.pathEntries],
    extraPathDirs: [...(r.extraPathDirs || [])],
  };
}

async function probeVersion(exe) {
  try {
    const res = await run(exe, ['--version'], {
      timeoutMs: VERSION_TIMEOUT_MS,
      maxBytes: 4096,
    });
    // A failed run has no version to report: its stderr is a diagnostic
    // ("... not found on PATH"), not an answer. Report null instead.
    if (!res.ok) return null;
    const text = `${res.stdout}\n${res.stderr}`;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) return trimmed.slice(0, VERSION_MAX_CHARS);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Detect python / pip / git / cli-hub on this machine.
 * @param {{ force?: boolean, probe?: (name: string) => string | null | Promise<string | null>,
 *           platform?: string, pythonPath?: string }} [opts]
 *        `pythonPath` is the configured launcher: used instead of the PATH scan
 *        when it names a real file.
 * @returns {Promise<{platform: string, python: {ok: boolean, path: string | null, version: string | null},
 *   pip: {ok: boolean}, git: {ok: boolean, path: string | null, version: string | null},
 *   cliHub: {ok: boolean, path: string | null, version: string | null}, pathEntries: string[]}>}
 */
export async function detectEnvironment(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const platform = options.platform || process.platform;
  const customProbe = typeof options.probe === 'function' ? options.probe : null;
  // The configured launcher is part of the key: switching pythonPath must not
  // keep answering from a result probed with the previous one.
  const configuredPython = typeof options.pythonPath === 'string' ? options.pythonPath.trim() : '';
  const cacheKey = customProbe || `default:${configuredPython}`;

  /**
   * Configured launcher (`pythonPath` in the plugin config). It wins over the
   * PATH scan only when it points at a real file: a typo in the config must not
   * silently disable the whole probe, and the user asked for *this* interpreter
   * precisely because the one on PATH is not the one they want.
   */
  const pythonOverride = (() => {
    const raw = typeof options.pythonPath === 'string' ? options.pythonPath.trim() : '';
    if (!raw) return null;
    try {
      return fs.statSync(raw).isFile() ? raw : null;
    } catch {
      return null;
    }
  })();

  if (!options.force) {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return cloneResult(hit.value);
  }

  const dirs = searchDirs(platform);

  const resolve = async (name) => {
    try {
      if (customProbe) return (await customProbe(name)) || null;
      return whichSync(name, { dirs, platform });
    } catch {
      return null;
    }
  };

  const firstFound = async (names) => {
    for (const n of names) {
      const found = await resolve(n);
      if (found) return found;
    }
    return null;
  };

  const result = {
    platform,
    python: { ok: false, path: null, version: null },
    pip: { ok: false },
    git: { ok: false, path: null, version: null },
    cliHub: { ok: false, path: null, version: null },
    pathEntries: dirs,
    extraPathDirs: extraDirsBeyondPath(platform),
  };

  try {
    const pythonNames = platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'];
    const pythonPath = pythonOverride || await firstFound(pythonNames);
    if (pythonPath) {
      result.python = { ok: true, path: pythonPath, version: await probeVersion(pythonPath) };
    }

    const pipPath = await firstFound(['pip', 'pip3']);
    if (pipPath) result.pip = { ok: true };

    const gitPath = await firstFound(['git']);
    if (gitPath) {
      result.git = { ok: true, path: gitPath, version: await probeVersion(gitPath) };
    }

    const hubPath = await firstFound(['cli-hub', 'cli_hub']);
    if (hubPath) {
      result.cliHub = { ok: true, path: hubPath, version: await probeVersion(hubPath) };
    }
  } catch {
    // Each probe above already swallows its own failure; this is the last belt.
  }

  cache.set(cacheKey, { at: Date.now(), value: result });
  return cloneResult(result);
}

// ---------------------------------------------------------------------------
// probeRequirements
// ---------------------------------------------------------------------------

/** Rewrite Linux-only hints on Windows (the contract forbids telling a Windows user to run apt). */
function platformHint(hint, platform) {
  if (platform === 'win32' && /apt(-get)?\s+install/i.test(hint)) {
    return 'install the matching desktop app (Windows has no apt)';
  }
  return hint;
}

function parseServiceTarget(text) {
  const m = /(?:^|[\s("'`=])(?:https?:\/\/)?([a-zA-Z0-9_.-]+|\[[0-9a-fA-F:]+\]):(\d{1,5})(?=[\s)"'`,;]|$)/.exec(text);
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, '');
  const port = Number(m[2]);
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port };
}

/**
 * Requirements text comes from the registry, and the public half of it is
 * written by third parties. An entry saying `… running at 10.0.0.5:6379`
 * would otherwise turn this plugin into a port scanner aimed at whatever the
 * entry names — LAN addresses and cloud metadata endpoints included. A "local
 * service" requirement means *this machine*, so anything that is not loopback
 * is refused here. (The caller checks the same thing before dialling; two
 * locks, one in each place that could be reached by accident.)
 */
const LOOPBACK_HOSTS = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1']);

function isLoopbackHost(host) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return false;
  if (LOOPBACK_HOSTS.has(h)) return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function tcpCheck(host, port, timeoutMs = TCP_TIMEOUT_MS) {
  if (!isLoopbackHost(host)) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    let timer = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { if (socket) socket.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    try {
      socket = net.connect({ host, port });
    } catch {
      resolve(false);
      return;
    }
    timer = setTimeout(() => finish(false), timeoutMs);
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

const STOPWORDS = new Set([
  'requires', 'require', 'needs', 'need', 'and', 'or', 'with', 'the', 'a', 'an', 'plus',
]);

/**
 * Parse a "bare command names" requires string, or null when it is prose we cannot verify.
 * Accepts "git", "python>=3.9, ffmpeg", "Python 3.10+", rejects "a GPU with 8GB VRAM".
 */
function commandTokens(text) {
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const names = [];
  for (const part of parts) {
    const compact = part.replace(/\s+/g, ' ').trim();
    const m = /^([A-Za-z0-9_.+-]+)(\s*(?:>=|<=|==|!=|>|<|=|~=|\^)?\s*\d[0-9A-Za-z.+\-_]*)?$/.exec(compact);
    if (!m) return null;
    const name = m[1].replace(/[<>=!~].*$/, '');
    if (!name) continue;
    if (STOPWORDS.has(name.toLowerCase())) continue;
    names.push(name);
  }
  return names.length ? names : null;
}

function emptyVerdict(platform) {
  return { platform };
}

/**
 * Probe a CliEntry's `requires` string against the local machine.
 * @param {{ requires?: string | null }} entry
 * @param {{ platform?: string, probe?: (name: string) => string | null,
 *           dirs?: string[], env?: { cliHubPath?: string } }} [opts]  test-only injection
 *        `env.cliHubPath` is the configured cli-hub launcher: it answers the
 *        `cli-hub` requirement directly instead of scanning PATH.
 * @returns {Promise<{verdict: 'ready'|'missing-deps'|'needs-api-key'|'needs-service'|'unknown',
 *   notes: string[], checks: {label: string, ok: boolean, hint: string}[]}>}
 */
export async function probeRequirements(entry, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const platform = options.platform || process.platform;

  const resolve = async (name) => {
    try {
      if (typeof options.probe === 'function') {
        const found = await options.probe(name);
        return found ? String(found) : null;
      }
      // Configured launcher (`cliHubPath` in the plugin config). Step 4 below
      // resolves `cli-hub` as a bare command name, so without this the knob was
      // accepted, stored, documented — and never consulted.
      const hub = typeof options.env?.cliHubPath === 'string' ? options.env.cliHubPath.trim() : '';
      if (hub && /^cli[-_]hub$/i.test(name)) {
        try {
          if (fs.statSync(hub).isFile()) return hub;
        } catch {
          /* fall through to the PATH scan */
        }
      }
      return whichSync(name, options.dirs ? { dirs: options.dirs, platform } : { platform });
    } catch {
      return null;
    }
  };

  try {
    const raw = entry && typeof entry === 'object' ? entry.requires : undefined;

    if (raw == null) {
      return { verdict: 'ready', notes: ['No extra requirements — nothing to check.'], checks: [] };
    }
    if (typeof raw !== 'string') {
      return {
        verdict: 'unknown',
        notes: [`Requirements field is not text (${typeof raw}) — treat it as unverified.`],
        checks: [],
      };
    }

    const requires = raw.trim();
    if (requires === '' || /^nothing$/i.test(requires)) {
      return { verdict: 'ready', notes: ['No extra requirements — nothing to check.'], checks: [] };
    }

    // 1. API key env var, e.g. MINIMAX_API_KEY
    if (/^[A-Z][A-Z0-9_]*$/.test(requires)) {
      const present = Boolean(process.env[requires]);
      const checks = [{
        label: requires,
        ok: present,
        hint: platformHint(present ? `${requires} is set` : `set ${requires} in the environment`, platform),
      }];
      return {
        verdict: 'needs-api-key',
        notes: [present
          ? `${requires} is set.`
          : `${requires} is not set — export it before running this harness.`],
        checks,
      };
    }

    // 2. Local service, e.g. "Ollama running at localhost:11434"
    if (/running at|localhost|127\.0\.0\.1/i.test(requires)) {
      const target = parseServiceTarget(requires);
      if (!target) {
        return {
          verdict: 'unknown',
          notes: [`Could not parse a host:port out of "${requires}" — treat it as unverified.`],
          checks: [],
        };
      }
      if (!isLoopbackHost(target.host)) {
        return {
          verdict: 'unknown',
          notes: [
            `"${requires}" names ${target.host}:${target.port}, which is not loopback — not probed.`,
            'This tool only reaches services running on this machine.',
          ],
          checks: [],
        };
      }
      const reachable = await tcpCheck(target.host, target.port);
      const checks = [{
        label: `tcp ${target.host}:${target.port}`,
        ok: reachable,
        hint: platformHint(
          reachable
            ? `service is listening on ${target.host}:${target.port}`
            : `start the required service and make it listen on ${target.host}:${target.port}`,
          platform,
        ),
      }];
      return {
        verdict: 'needs-service',
        notes: [reachable
          ? `Service is reachable at ${target.host}:${target.port}.`
          : `Nothing is listening on ${target.host}:${target.port} — this harness needs a local service.`],
        checks,
      };
    }

    // 3. apt package line
    const apt = /^apt(?:-get)?\s+install\s+(.+)$/i.exec(requires);
    if (apt) {
      const pkgs = apt[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const checks = [];
      for (const pkg of pkgs) {
        const found = await resolve(pkg);
        checks.push({
          label: pkg,
          ok: Boolean(found),
          hint: platformHint(
            found ? `resolved at ${found}` : `run: apt install ${pkg}`,
            platform,
          ),
        });
      }
      const missing = checks.filter((c) => !c.ok).map((c) => c.label);
      return {
        verdict: missing.length === 0 ? 'ready' : 'missing-deps',
        notes: missing.length === 0
          ? [`All packages resolve on this ${platform}: ${checks.map((c) => c.label).join(', ')}.`]
          : platform === 'win32'
            ? [`Linux packages required: ${missing.join(', ')} — install the matching desktop app (Windows has no apt).`]
            : [`Missing packages on this ${platform}: ${missing.join(', ')}.`],
        checks,
      };
    }

    // 4. Bare command names, e.g. "git, python>=3.9"
    const names = commandTokens(requires);
    if (names) {
      const checks = [];
      for (const name of names) {
        const found = await resolve(name);
        checks.push({
          label: name,
          ok: Boolean(found),
          hint: platformHint(
            found ? `resolved at ${found}` : `install ${name} and make sure it is on PATH`,
            platform,
          ),
        });
      }
      const missing = checks.filter((c) => !c.ok).map((c) => c.label);
      return {
        verdict: missing.length === 0 ? 'ready' : 'missing-deps',
        notes: missing.length === 0
          ? [`All requirements resolve on this ${platform}: ${checks.map((c) => c.label).join(', ')}.`]
          : [`Missing on this ${platform}: ${missing.join(', ')}.`],
        checks,
      };
    }

    // 5. Anything else: say so instead of guessing.
    return {
      verdict: 'unknown',
      notes: [`Could not verify "${requires}" automatically — treat it as unverified.`],
      checks: [],
    };
  } catch (e) {
    return {
      verdict: 'unknown',
      notes: [`Requirement probe failed: ${String((e && e.message) || e)}`],
      checks: [],
    };
  }
}
