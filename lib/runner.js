// Process execution layer.
// Contract: ARCHITECTURE.md -> "lib/runner.js".
//
// Hard rules, do not relax:
//   - spawn with shell:false, never build a shell string.
//   - timeout -> SIGTERM, then SIGKILL after 3 s, timedOut:true, ok:false.
//   - stdout/stderr truncated independently to maxBytes, tail kept, prefixed
//     with "[truncated, kept last N of M bytes]\n".
//   - honour opts.signal (AbortSignal).
//   - ENOENT is a returned object, never a throw.
//   - never reject: every failure lives in the returned object.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 16_384;
const KILL_GRACE_MS = 3_000;
const HARD_STOP_MS = 2_000;

function pathextList(platform = process.platform) {
  if (platform !== 'win32') return [''];
  const raw = process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD';
  const list = raw.split(';').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ['.COM', '.EXE', '.BAT', '.CMD'];
}

function isExecutableFile(p, platform = process.platform) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve an executable name to an absolute path, or null.
 * Windows: honours PATHEXT (python -> python.exe/.bat/.cmd/...).
 * opts: { dirs?: string[], platform?: NodeJS.Platform }  (dirs replaces PATH)
 */
export function whichSync(name, opts = {}) {
  try {
    if (typeof name !== 'string' || name.trim() === '') return null;
    const platform = opts.platform || process.platform;
    const P = platform === 'win32' ? path.win32 : path.posix;
    const raw = name.trim();

    if (raw.includes('/') || raw.includes('\\')) {
      const abs = P.resolve(raw);
      return isExecutableFile(abs, platform) ? abs : null;
    }

    const dirs = Array.isArray(opts.dirs) && opts.dirs.length
      ? opts.dirs
      : String(process.env.PATH || '')
        .split(platform === 'win32' ? ';' : ':')
        .filter(Boolean);

    const exts = pathextList(platform);
    const lower = raw.toLowerCase();
    const names = [];
    if (platform === 'win32' && exts.some((e) => lower.endsWith(e.toLowerCase()))) {
      names.push(raw);
    } else if (platform === 'win32') {
      for (const e of exts) names.push(raw + e);
      names.push(raw);
    } else {
      names.push(raw);
    }

    for (const d of dirs) {
      const dir = String(d || '').trim().replace(/^"(.*)"$/, '$1');
      if (!dir) continue;
      for (const n of names) {
        const candidate = P.join(dir, n);
        if (isExecutableFile(candidate, platform)) return P.resolve(candidate);
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Collects a stream, counting every byte but retaining only the tail.
function makeCollector(maxBytes) {
  const chunks = [];
  let total = 0;

  function trim() {
    let keep = 0;
    for (let i = chunks.length - 1; i >= 0; i--) {
      keep += chunks[i].length;
      if (keep >= maxBytes + 4) {
        if (i > 0) chunks.splice(0, i);
        return;
      }
    }
  }

  return {
    push(chunk) {
      if (!chunk || chunk.length === 0) return;
      total += chunk.length;
      chunks.push(chunk);
      trim();
    },
    finish() {
      const buf = chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
      if (buf.length <= maxBytes) {
        return { text: buf.toString('utf8'), truncated: false };
      }
      let tail = buf.subarray(buf.length - maxBytes);
      // Do not start the kept tail in the middle of a UTF-8 character.
      let cut = 0;
      while (cut < tail.length && cut < 4 && (tail[cut] & 0xc0) === 0x80) cut++;
      tail = tail.subarray(cut);
      return {
        text: `[truncated, kept last ${tail.length} of ${total} bytes]\n${tail.toString('utf8')}`,
        truncated: true,
      };
    },
  };
}

/**
 * cmd.exe quoting for a single argument.
 *
 * Inside a double-quoted region cmd treats `& | < > ( )` literally, so quoting
 * is enough for those; `"` is escaped by doubling it. `%` cannot be escaped
 * inside quotes on a command line, which is acceptable here: the install path
 * refuses `%` outright (hasShellOperator in tools.js), and `run` arguments come
 * from the caller who could type the same text into their own cmd window.
 */
function quoteForCmd(value) {
  const s = String(value);
  if (s === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Windows batch shims (.cmd/.bat) can only be started through cmd.exe. */
function isCmdShim(target) {
  if (process.platform !== 'win32') return false;
  const ext = path.extname(String(target)).toLowerCase();
  return ext === '.cmd' || ext === '.bat';
}

/**
 * Run a command without a shell.
 * @returns {Promise<{ok:boolean, code:number|null, signal:string|null,
 *   stdout:string, stderr:string, truncated:boolean, durationMs:number, timedOut:boolean}>}
 */
export function run(cmd, args = [], opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const startedAt = Date.now();
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.floor(options.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes >= 0
    ? Math.floor(options.maxBytes)
    : DEFAULT_MAX_BYTES;
  const argv = Array.isArray(args) ? args : [];

  const out = makeCollector(maxBytes);
  const err = makeCollector(maxBytes);

  let settled = false;
  let timedOut = false;
  let aborted = false;
  let killSignal = null;
  let timer = null;
  let killTimer = null;
  let hardTimer = null;
  let onAbort = null;

  return new Promise((resolve) => {
    const clearTimers = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (hardTimer) clearTimeout(hardTimer);
      timer = killTimer = hardTimer = null;
    };

    const build = (code, signal, extra = {}) => {
      const outRes = out.finish();
      const errRes = err.finish();
      let finalCode = typeof code === 'number' ? code : null;
      let finalSignal = typeof signal === 'string' ? signal : null;
      if (timedOut || aborted) {
        finalCode = null;
        finalSignal = killSignal || 'SIGTERM';
      }
      if (extra.spawnFailed) {
        finalCode = null;
        finalSignal = null;
      }
      const stderr = typeof extra.stderrText === 'string' ? extra.stderrText : errRes.text;
      return {
        ok: finalCode === 0 && !timedOut && !aborted && !extra.spawnFailed,
        code: finalCode,
        signal: finalSignal,
        stdout: outRes.text,
        stderr,
        truncated: outRes.truncated || errRes.truncated,
        durationMs: Math.max(0, Date.now() - startedAt),
        timedOut,
        // ENOENT: the binary itself is not there. Callers use this to say
        // "install it first" instead of echoing a bare exit code.
        notFound: Boolean(extra.notFound),
      };
    };

    const settle = (code, signal, extra) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (options.signal && onAbort) {
        try { options.signal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      }
      resolve(build(code, signal, extra));
    };

    let child;
    let shimUsed = false;
    try {
      const env = options.env && typeof options.env === 'object'
        ? { ...process.env, ...options.env }
        : process.env;
      const spawnOpts = {
        cwd: options.cwd || undefined,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      };
      if (isCmdShim(cmd) && !fs.existsSync(cmd)) {
        // A missing .cmd would otherwise be "started" fine by cmd.exe, which
        // then exits 1 with a message on stderr — indistinguishable from a real
        // failure. Callers depend on `notFound` to say "install it first".
        settle(null, null, { notFound: true, spawnFailed: true, stderrText: `${cmd} was not found` });
        return;
      }
      if (isCmdShim(cmd)) {
        // npm / pnpm / yarn / cli-hub all ship as .cmd on Windows, and Node
        // (>= 20.12.2, CVE-2024-27980) refuses to spawn a batch file without a
        // shell: the call fails with EINVAL, not ENOENT, so callers that own
        // an absolute path still cannot start it. cmd.exe is the only host for
        // one, so the argument line is quoted here and passed verbatim — Node
        // must not re-quote what cmd is about to parse.
        shimUsed = true;
        const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
        const line = [cmd, ...argv].map(quoteForCmd).join(' ');
        child = spawn(comspec, ['/d', '/s', '/c', `"${line}"`], {
          ...spawnOpts,
          windowsVerbatimArguments: true,
        });
      } else {
        child = spawn(cmd, argv, spawnOpts);
      }
    } catch (e) {
      settle(null, null, {
        spawnFailed: true,
        stderrText: String((e && e.message) || e || `${cmd} failed to spawn`),
      });
      return;
    }

    /**
     * Killing the direct child leaves its descendants behind, and both `pip
     * install` and `npm install` spawn their own subprocesses. On Windows the
     * timeout therefore has to take the whole tree down: `taskkill /T` walks
     * it, and `child.kill()` does not. POSIX keeps the plain signal — the
     * process-group trick needs `detached: true`, which changes how the pipes
     * are wired.
     */
    const killTree = (signal) => {
      const pid = child.pid;
      if (process.platform === 'win32' && pid) {
        try {
          spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          }).on('error', () => {});
          return;
        } catch {
          // Fall through to the plain signal below.
        }
      }
      try { child.kill(signal); } catch { /* already gone */ }
    };

    const killNow = () => {
      if (settled) return;
      killSignal = killSignal || 'SIGTERM';
      killTree('SIGTERM');
      killTimer = setTimeout(() => {
        killSignal = 'SIGKILL';
        killTree('SIGKILL');
        hardTimer = setTimeout(() => settle(null, null), HARD_STOP_MS);
      }, KILL_GRACE_MS);
    };

    child.on('error', (e) => {
      const missing = e && e.code === 'ENOENT';
      const invalid = e && e.code === 'EINVAL';
      settle(null, null, {
        spawnFailed: true,
        notFound: missing,
        stderrText: missing
          ? (shimUsed
            ? `${cmd} could not be started: cmd.exe was not found (ComSpec)`
            : `${cmd} not found on PATH`)
          : invalid
            ? `${cmd} is a Windows batch file and needs cmd.exe to run (spawn EINVAL)`
            : String((e && e.message) || e || `${cmd} failed to spawn`),
      });
    });

    child.on('close', (code, signal) => {
      settle(code, signal);
    });

    if (child.stdout) child.stdout.on('data', (c) => out.push(c));
    if (child.stderr) child.stderr.on('data', (c) => err.push(c));

    if (child.stdin) {
      child.stdin.on('error', () => { /* child exited before reading stdin */ });
      try {
        if (options.input != null) child.stdin.write(options.input);
        child.stdin.end();
      } catch { /* stream gone */ }
    }

    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killNow();
    }, timeoutMs);

    if (options.signal) {
      onAbort = () => {
        if (settled) return;
        aborted = true;
        killNow();
      };
      if (options.signal.aborted) onAbort();
      else {
        try { options.signal.addEventListener('abort', onAbort, { once: true }); } catch { /* ignore */ }
      }
    }
  });
}
