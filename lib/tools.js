/**
 * Tool layer for dsh-cli-anything.
 *
 * Everything here is a thin projection of `api` (built in lib/index.js) onto
 * DSH tool definitions. No I/O lives in this file — if you find yourself
 * importing node:fs here, the logic belongs in registry/detect/runner instead.
 *
 * Registration contract (verified against dsh-mcp-connector/lib/tools.js:766):
 *   ctx.tools.register(def) -> disposer
 *   def = { name, description, parameters, output, timeoutMs?, execute(args, exec) }
 */

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    detail: { type: 'object', additionalProperties: true },
  },
  required: ['ok', 'message'],
  additionalProperties: true,
};

/** Plain renderer: the message is the whole story. */
const plainOutput = {
  schema: RESULT_SCHEMA,
  render(_args, value) {
    return [{ type: 'text', text: String(value?.message ?? '') }];
  },
};

/** Renderer that appends an optional fenced block for machine-readable detail. */
function detailOutput(pick) {
  return {
    schema: RESULT_SCHEMA,
    render(_args, value) {
      const lines = [String(value?.message ?? '')];
      const extra = value?.detail ? pick(value.detail) : null;
      if (extra) lines.push('', extra);
      return [{ type: 'text', text: lines.join('\n') }];
    },
  };
}

// ---------------------------------------------------------------------------
// formatting helpers
// ---------------------------------------------------------------------------

/** Keep a one-line summary short enough to survive a narrow transcript. */
/**
 * Build a child environment that can see the tools we detected outside PATH.
 * Always starts from process.env — passing a partial env would strip PATH,
 * HOME, SystemRoot and everything else the child needs.
 * Returns undefined when there is nothing to add (spawn then inherits).
 */
function childEnvWith(env) {
  const extra = Array.isArray(env?.extraPathDirs) ? env.extraPathDirs.filter(Boolean) : [];
  if (extra.length === 0) return undefined;
  const sep = process.platform === 'win32' ? ';' : ':';
  const base = String(process.env.PATH || process.env.Path || '');
  const merged = { ...process.env };
  // Windows environment keys are case-insensitive, so process.env can carry
  // both `Path` and `PATH`. Delete every non-canonical variant before setting
  // the merged one, or the child's lookup order depends on which key the OS
  // happens to pick.
  for (const key of Object.keys(merged)) {
    if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete merged[key];
  }
  merged.PATH = `${extra.join(sep)}${base ? sep + base : ''}`;
  return merged;
}

/**
 * Install commands come from the registry — i.e. from JSON served over the
 * network, partly written by third parties. Running them verbatim is arbitrary
 * remote code execution with extra steps, and a metacharacter blacklist does
 * not help: `node -e "..."`, `python -c "..."`, `cmd /c ...` and
 * `powershell -Command ...` all contain zero shell metacharacters.
 *
 * So we do not interpret the string. We recognise a small set of installer
 * shapes, and anything else is shown to the caller instead of executed.
 *
 *   pip install <spec>...          pip3 install ...
 *   python -m pip install ...      uv pip install ... / uv tool install ...
 *   pipx install ...               npm install -g ... / npm i -g ...
 *   brew install ...               winget install ...
 *   apt install ... / apt-get ...  cargo install ... / go install ...
 *
 * Notes on the shape checks:
 *   - `--index-url`, `--extra-index-url`, `--find-links` are refused: they let a
 *     registry entry redirect the installer at an arbitrary host.
 *   - `-r/--requirement`, `-e/--editable` are refused for the same reason
 *     (arbitrary local or remote file).
 *   - Every argv element is plain (no shell operators, no quotes needed).
 */

/** Installer heads we are willing to spawn. Keyed by lowercased argv[0]. */
const INSTALLERS = new Set([
  'pip', 'pip3', 'pipx',
  'npm', 'pnpm', 'yarn',
  'brew', 'winget', 'apt', 'apt-get', 'dnf', 'yum', 'pacman', 'apk', 'zypper',
  'cargo', 'go', 'uv', 'python', 'python3',
]);

/**
 * What each installer is allowed to be asked to DO. The head whitelist alone
 * constrains nothing: `npm exec`, `pnpm dlx`, `yarn dlx` and `go run` turn the
 * same trusted binary into a general-purpose package runner, while
 * `npm publish` and `pip download` move data outward. So the verb is
 * whitelisted too, and anything not listed here is refused.
 *
 * `python`/`python3` are listed with `install` because the verb sits after
 * `-m pip` (`python3 -m pip install …`); `verbIndexOf` knows the offset.
 */
const INSTALLER_VERBS = {
  pip: ['install'],
  pip3: ['install'],
  pipx: ['install', 'install-all', 'upgrade'],
  npm: ['install', 'i', 'ci', 'add', 'install-test'],
  pnpm: ['install', 'i', 'add'],
  yarn: ['install', 'add'],
  brew: ['install'],
  winget: ['install'],
  apt: ['install'],
  'apt-get': ['install'],
  dnf: ['install'],
  yum: ['install'],
  pacman: ['-s', '-sy', '-syu', '-syuu', '--sync'],
  apk: ['add'],
  zypper: ['install'],
  cargo: ['install'],
  go: ['install'],
  uv: ['install', 'add', 'sync'],
  python: ['install'],
  python3: ['install'],
};

/**
 * Flags that turn an installer into a downloader for arbitrary content.
 *
 * Every long flag that has a short spelling lists BOTH: `pip install -t /tmp/x`
 * is `--target` and `pip install -C key=value` is `--config-settings`. A list
 * with only the long form is a list with a hole in it.
 */
const REFUSED_FLAGS = [
  '--index-url', '-i', '--extra-index-url', '--find-links', '-f',
  '--requirement', '-r', '--editable', '-e', '--trusted-host', '--registry',
  '--target', '-t', '--prefix', '--root', '--config-settings', '-C',
];

/** Interpreter flags that mean "execute this string". */
const INTERPRETER_EVAL_FLAGS = new Set(['-c', '-e', '--eval', '--command', '-Command', '-EncodedCommand']);

function hasShellOperator(s) {
  return /[|&;<>()`$\\"'*?{}[\]\n\r]/.test(s);
}

/**
 * A refused flag is refused in every spelling the installers accept, not just
 * the canonical one:
 *   `--registry=x`  (long flag, value glued with `=`)
 *   `-fURL`         (short flag, value glued on — same flag as `-f URL`)
 *   `-f` `URL`      (two arguments)
 * Equality alone let every `=` and glued form through.
 */
function matchesFlag(arg, flag) {
  if (arg === flag) return true;
  if (arg.startsWith(`${flag}=`)) return true;
  // Long flags never carry a glued value without `=`.
  if (flag.startsWith('--')) return false;
  // Short flag with the value attached: `-fhttps://…` means `-f https://…`.
  return arg.length > flag.length && arg.startsWith(flag);
}

/**
 * Index of the verb in argv. `python -m pip install X` and `uv tool install X`
 * put the action after a module/subcommand word; pacman spells it as a flag
 * cluster (`-S`, `-Syu`); everything else starts at argv[1].
 */
function verbIndexOf(head, argv) {
  if (head === 'pacman') {
    return argv.length > 1 && /^-s/i.test(argv[1]) ? 1 : -1;
  }
  let skip = 1;
  if (head === 'python' || head === 'python3') skip = 3; // python -m pip <verb>
  else if (head === 'uv' && /^(tool|pip)$/i.test(argv[1] ?? '')) skip = 2; // uv tool <verb>
  for (let i = skip; i < argv.length; i += 1) {
    if (!argv[i].startsWith('-')) return i;
  }
  return -1;
}

/**
 * @returns {{ok:true, argv:string[], usesGit:boolean}
 *          |{ok:false, reason:string, argv:string[]|null}}
 */
function parseInstallCommand(cmd) {
  const raw = String(cmd ?? '').trim();
  if (!raw) return { ok: false, reason: 'the registry entry has an empty install command', argv: null };

  const argv = raw.split(/\s+/).filter(Boolean);
  const head = argv[0].toLowerCase().replace(/\.exe$/, '');

  if (!INSTALLERS.has(head)) {
    return {
      ok: false,
      reason: `"${argv[0]}" is not an installer this tool is willing to spawn`,
      argv,
    };
  }

  // `python`/`python3` are only accepted as `-m pip ...`.
  if (head === 'python' || head === 'python3') {
    const isPip = argv[1] === '-m' && String(argv[2] ?? '').toLowerCase() === 'pip';
    if (!isPip) {
      return { ok: false, reason: `"${raw}" runs an interpreter, not an installer`, argv };
    }
  }

  for (const arg of argv.slice(1)) {
    if (INTERPRETER_EVAL_FLAGS.has(arg)) {
      return { ok: false, reason: `"${arg}" tells the installer to evaluate code`, argv };
    }
    const refused = REFUSED_FLAGS.find((flag) => matchesFlag(arg, flag));
    if (refused) {
      return { ok: false, reason: `"${refused}" can redirect the installer at arbitrary content`, argv };
    }
    if (hasShellOperator(arg)) {
      return { ok: false, reason: `argument "${clip(arg, 40)}" contains shell syntax`, argv };
    }
    // A bare `=` or a URL is fine (pip install git+https://...#subdirectory=x);
    // what we reject is anything a shell would have to expand.
  }

  // The verb is part of the contract: `npm exec` / `go run` / `npm publish`
  // are the same binary in a mode that executes or exports instead of
  // installing, so the head check alone does not constrain behaviour.
  const verbIndex = verbIndexOf(head, argv);
  if (verbIndex === -1) {
    return { ok: false, reason: `"${raw}" does not name an install action`, argv };
  }
  if (!(INSTALLER_VERBS[head] || []).includes(argv[verbIndex].toLowerCase())) {
    return {
      ok: false,
      reason: `"${head} ${argv[verbIndex]}" is not an install action this tool will run`,
      argv,
    };
  }

  // A target is required — and it has to come *after* the verb, because the
  // verb itself is a bare word that used to satisfy this check on its own.
  if (!argv.slice(verbIndex + 1).some((arg) => !arg.startsWith('-'))) {
    return { ok: false, reason: 'the install command names no package', argv };
  }

  const usesGit = argv.some((arg) => /^git\+/.test(arg) || arg === 'clone' || /^git@/.test(arg));
  return { ok: true, argv, usesGit };
}

/** Run `fn` over `items` with at most `limit` in flight, preserving order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function clip(text, max = 88) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function formatEntryLine(entry) {
  const req = entry.requires ? ` · requires: ${clip(entry.requires, 60)}` : '';
  return `- ${entry.name} — ${clip(entry.description, 80)}${req}`;
}

const VERDICT_LABEL = {
  ready: 'ready to run',
  'missing-deps': 'missing dependencies',
  'needs-api-key': 'needs an API key',
  'needs-service': 'needs a local service',
  unknown: 'could not verify',
};

function formatProbe(probe) {
  if (!probe) return 'dependency check: not performed';
  const head = `dependency check: ${VERDICT_LABEL[probe.verdict] ?? probe.verdict}`;
  if (!probe.notes?.length) return head;
  return [head, ...probe.notes.map((n) => `  · ${n}`)].join('\n');
}

/** Turn arbitrary CLI output into something a model can quote without guessing. */
function block(text, max = 6000) {
  const s = String(text ?? '').trimEnd();
  if (!s) return '(no output)';
  return s.length <= max ? s : `${s.slice(0, max)}\n… [output continues, ${s.length} chars total]`;
}

// ---------------------------------------------------------------------------
// registration
// ---------------------------------------------------------------------------

/**
 * @param {object} ctx    DSH plugin context
 * @param {object} api    { loadRegistry, detectEnvironment, probeRequirements, run, whichSync, config }
 * @returns {Function[]}  disposers
 */
export function registerTools(ctx, api) {
  if (typeof ctx?.tools?.register !== 'function') {
    // Older hosts have no tool registry. Fail loudly at install time rather
    // than silently registering nothing and looking broken later.
    throw new Error(
      'dsh-cli-anything: this DSH build has no ctx.tools.register — the host is too old for this plugin',
    );
  }

  const disposers = [];
  const reg = (def) => {
    const dispose = ctx.tools.register(def);
    if (typeof dispose === 'function') disposers.push(dispose);
  };

  const cfg = api.config ?? {};
  const defaultTimeout = Number(cfg.defaultTimeoutMs) > 0 ? Number(cfg.defaultTimeoutMs) : 120_000;
  const maxBytes = Number(cfg.maxOutputBytes) > 0 ? Number(cfg.maxOutputBytes) : 16_384;

  /**
   * One resolver for every tool. `detectEnvironment` searches directories that
   * are deliberately NOT on PATH (pip drops console scripts into
   * %APPDATA%\Python\Python3xx\Scripts, Git into Program Files\Git\cmd). The
   * child processes get those dirs injected, so resolving against plain PATH
   * inside this process would answer a different question than the one the
   * caller is asking — that is how a successful install used to be reported as
   * "still not on PATH" while `run` worked fine.
   */
  const makeResolver = async () => {
    let dirs = null;
    try {
      const env = await api.detectEnvironment();
      const merged = [...(env.extraPathDirs ?? []), ...(env.pathEntries ?? [])].filter(Boolean);
      if (merged.length) dirs = merged;
    } catch {
      /* fall back to plain PATH */
    }
    return (name) => api.whichSync(name, dirs ? { dirs } : undefined);
  };

  // -- list -----------------------------------------------------------------

  reg({
    name: 'cli_anything_list',
    description:
      'List CLIs available through the CLI-Anything registry (cli-hub), optionally filtered by category or source. '
      + 'Use this when the user asks what CLIs/harnesses exist, or before guessing a name.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Filter by registry category, e.g. "diagrams", "video", "office".' },
        source: { type: 'string', enum: ['harness', 'public'], description: 'Filter by registry half. Omit for both.' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max entries to list. Default 50.' },
      },
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 20_000,
    async execute(args = {}) {
      const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 500);
      const reg2 = await api.loadRegistry();
      let clis = reg2.clis ?? [];
      if (args.source) clis = clis.filter((e) => e._source === args.source);
      if (args.category) {
        const want = String(args.category).toLowerCase();
        clis = clis.filter((e) => String(e.category ?? '').toLowerCase() === want);
      }
      if (!clis.length) {
        return {
          ok: false,
          message: `No entries matched (category=${args.category ?? '*'}, source=${args.source ?? '*'}); the registry has ${reg2.clis?.length ?? 0} entries.`,
          detail: { categories: reg2.categories ?? [] },
        };
      }
      const shown = clis.slice(0, limit);
      const byCat = new Map();
      for (const e of shown) {
        const c = e.category || 'uncategorized';
        if (!byCat.has(c)) byCat.set(c, []);
        byCat.get(c).push(e);
      }
      const lines = [
        `${clis.length} entries${args.category ? ` in "${args.category}"` : ''}, showing ${shown.length} (registry source: ${reg2.source}${reg2.stale ? ', stale' : ''}):`,
      ];
      for (const [cat, items] of [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        lines.push('', cat.toUpperCase());
        for (const e of items) lines.push(formatEntryLine(e));
      }
      return {
        ok: true,
        message: lines.join('\n'),
        detail: { total: clis.length, shown: shown.length, list: lines.join('\n'), categories: reg2.categories ?? [] },
      };
    },
  });

  // -- search ---------------------------------------------------------------

  reg({
    name: 'cli_anything_search',
    description:
      'Search the CLI-Anything registry by name, display name, description or category. '
      + 'Use this when the user names a task ("make a diagram", "edit audio") rather than an exact CLI name.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring to search for.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max results. Default 20.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 20_000,
    async execute(args = {}) {
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, message: 'query is empty — pass something to search for.' };
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
      const reg2 = await api.loadRegistry();
      const hits = api.searchEntries(reg2.clis ?? [], query);
      if (!hits.length) {
        return {
          ok: false,
          message: `Nothing in the registry matches "${query}". Try cli_anything_list to browse ${reg2.clis?.length ?? 0} entries by category.`,
        };
      }
      const shown = hits.slice(0, limit);
      const lines = [`${hits.length} match(es) for "${query}", showing ${shown.length}:`];
      for (const e of shown) lines.push(formatEntryLine(e));
      return {
        ok: true,
        message: lines.join('\n'),
        detail: { query, total: hits.length, shown: shown.length, list: lines.join('\n') },
      };
    },
  });

  // -- info -----------------------------------------------------------------

  reg({
    name: 'cli_anything_info',
    description:
      'Show one CLI in detail: description, install command, entry point, and — unlike cli-hub — a real check of whether its '
      + 'requirements are satisfied on THIS machine (commands on PATH, API key env vars, localhost services).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Registry name, e.g. "mermaid". Case-insensitive.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 30_000,
    async execute(args = {}) {
      const name = String(args.name ?? '').trim();
      if (!name) return { ok: false, message: 'name is empty.' };
      const reg2 = await api.loadRegistry();
      const entry = api.findEntry(reg2.clis ?? [], name);
      if (!entry) {
        const near = api.searchEntries(reg2.clis ?? [], name).slice(0, 3).map((e) => e.name);
        return {
          ok: false,
          message: near.length
            ? `No CLI named "${name}". Closest: ${near.join(', ')}.`
            : `No CLI named "${name}", and nothing similar. Run cli_anything_list to browse.`,
        };
      }
      const probe = await api.probeRequirements(entry);
      const findInfo = await makeResolver();
      const installed = findInfo(entry.entry_point);
      const lines = [
        `${entry.display_name || entry.name} (${entry.name}) v${entry.version} — ${entry.category}`,
        '',
        clip(entry.description, 400),
        '',
        `entry point: ${entry.entry_point}${installed ? ` (found at ${installed})` : ' (not found — not installed, or installed outside PATH)'}`,
        `install:     ${entry.install_cmd}`,
        formatProbe(probe),
      ];
      if (entry.requires) lines.push(`requires:    ${entry.requires}`);
      if (entry.homepage) lines.push(`homepage:    ${entry.homepage}`);
      // Reported, never fetched: `skill_md` points at a file in the upstream
      // repo, and pulling third-party prose into the conversation on the
      // strength of a registry field is not this tool's call to make.
      if (entry.skill_md) {
        lines.push(`upstream doc: ${entry.skill_md} (upstream's own notes for this harness — read it yourself if you plan to build on it)`);
      }
      if (entry.contributors?.length) {
        lines.push(`contributor: ${entry.contributors.map((c) => c.name).join(', ')}`);
      }
      // The verdict is a CATEGORY (`needs-api-key` stays `needs-api-key` even
      // when the variable is exported — that is the frozen contract in
      // ARCHITECTURE.md:142). So say what the category means for this entry
      // instead of repeating "installing won't help" at every non-ready one.
      if (probe.verdict !== 'ready') {
        const satisfied = (probe.checks ?? []).filter((c) => c.ok).map((c) => c.label);
        lines.push('', `→ verdict: ${VERDICT_LABEL[probe.verdict] ?? probe.verdict}.`);
        if (probe.verdict === 'needs-api-key') {
          lines.push(satisfied.length
            ? `  The key looks set (${satisfied.join(', ')}), so this is the category, not a missing value — check the notes above.`
            : '  An install does not set the key: export it in the environment before running this harness.');
        } else if (probe.verdict === 'needs-service') {
          lines.push(satisfied.length
            ? `  The service answered (${satisfied.join(', ')}) — this is the category, not a failure.`
            : '  An install does not start the service: start it locally, then run this harness.');
        } else if (probe.verdict === 'missing-deps') {
          lines.push('  An install does not pull these in: they are system packages, not part of the harness.');
        } else {
          lines.push('  The requirement could not be verified — installing is not the whole story here.');
        }
      }
      return {
        ok: true,
        message: lines.join('\n'),
        detail: { entry, probe, installedAt: installed, registrySource: reg2.source, stale: reg2.stale },
      };
    },
  });

  // -- install --------------------------------------------------------------

  reg({
    name: 'cli_anything_install',
    description:
      'Install a CLI from the registry by running its upstream install command. Use dryRun first to see the command and '
      + 'whether its dependencies are already present. Never guesses: if git is missing and the command needs it, it stops and says so.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Registry name, e.g. "mermaid".' },
        dryRun: { type: 'boolean', description: 'Only report the command and the dependency check. Default false.' },
        allowPublic: {
          type: 'boolean',
          description:
            'Entries from the third-party public registry are never executed unless this is true. '
            + 'The harness half (the project\'s own list) needs no opt-in. Default false.',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 660_000,
    async execute(args = {}, exec) {
      const name = String(args.name ?? '').trim();
      if (!name) return { ok: false, message: 'name is empty.' };
      const reg2 = await api.loadRegistry();
      const entry = api.findEntry(reg2.clis ?? [], name);
      if (!entry) return { ok: false, message: `No CLI named "${name}" in the registry.` };

      const probe = await api.probeRequirements(entry);
      const cmd = String(entry.install_cmd ?? '').trim();
      if (!cmd) return { ok: false, message: `${entry.name} has no install command in the registry.` };

      // Never execute the registry string verbatim. Recognise an installer
      // shape, or hand the command back to the caller.
      //
      // This runs *before* the dry run on purpose: a dry run that says ok for a
      // command the real run would refuse is worse than no dry run — the caller
      // reads "ok", assumes the command is fine, and fires the real call next.
      const parsed = parseInstallCommand(cmd);

      if (args.dryRun) {
        const lines = [
          'Dry run — nothing executed.',
          `command:  ${cmd}`,
          formatProbe(probe),
          '',
        ];
        if (parsed.ok) {
          lines.push('validation: a real run would be accepted — the installer, the verb and the arguments are all recognised.');
        } else {
          lines.push(`validation: a real run would be REFUSED — ${parsed.reason}.`);
          lines.push('The registry string is treated as data; it is not handed to a shell.');
        }
        if (entry._source === 'public' && args.allowPublic !== true) {
          lines.push('', 'source: public (third-party) — a real run also needs allowPublic:true.');
        }
        return {
          ok: parsed.ok,
          message: lines.join('\n'),
          detail: { entry: entry.name, command: cmd, probe, argv: parsed.argv, allowed: parsed.ok, source: entry._source },
        };
      }

      if (!parsed.ok) {
        return {
          ok: false,
          message: [
            `Not running ${entry.name}'s install command: ${parsed.reason}.`,
            `command: ${cmd}`,
            'The registry string is treated as data. Run it yourself if you trust it.',
          ].join('\n'),
          detail: { entry: entry.name, command: cmd, argv: parsed.argv, source: entry._source },
        };
      }

      // Entries from the third-party public registry get no execution unless the
      // caller explicitly opts in — the harness half is the project's own list,
      // the public half is anyone's pull request.
      if (entry._source === 'public' && args.allowPublic !== true) {
        return {
          ok: false,
          message: [
            `${entry.name} comes from the public registry (third-party), so it is not installed automatically.`,
            `command: ${cmd}`,
            'Pass allowPublic:true to install it anyway, or run the command yourself.',
          ].join('\n'),
          detail: { entry: entry.name, command: cmd, source: entry._source },
        };
      }

      // Git and the Python launchers often live in directories that are not on
      // PATH (the Windows installer does not add them). We can find them, but a
      // child process cannot unless we inject the same directories.
      const env0 = await api.detectEnvironment();

      if (parsed.usesGit && !env0.git?.ok) {
        return {
          ok: false,
          message: [
            `Cannot install ${entry.name}: its upstream command needs git, and git was not found.`,
            `command: ${cmd}`,
            'fix one of these, then retry:',
            '  · install git — Windows: winget install --id Git.Git -e ; macOS: brew install git ; Debian: sudo apt install git',
            '  · or pull the sources without git, then pip install -e the result:',
            '      1) GET https://api.github.com/repos/HKUDS/CLI-Anything/git/trees/main?recursive=1',
            `      2) keep every blob under "${entry.name}/agent-harness/"`,
            '      3) GET https://raw.githubusercontent.com/HKUDS/CLI-Anything/main/<path> for each, same relative path on disk',
            '      4) pip install -e <dir>/agent-harness',
          ].join('\n'),
          detail: { command: cmd, git: env0.git },
        };
      }

      const [head, ...rest] = parsed.argv;
      // Resolve the installer to an absolute path first. On Windows a bare
      // `npm` cannot be spawned (CreateProcess only appends .exe, npm ships as
      // npm.cmd) — and `find` searches the same extra dirs the child gets, so a
      // pip installed into %APPDATA%\…\Scripts is found here too. When nothing
      // resolves the bare name is kept and `result.notFound` reports it below.
      const find = await makeResolver();
      const exe = find(head) ?? head;
      const result = await api.run(exe, rest, {
        timeoutMs: 600_000,
        maxBytes,
        env: childEnvWith(env0),
        signal: exec?.signal,
      });

      const tail = block(result.stderr || result.stdout, 2000);
      if (result.notFound) {
        return {
          ok: false,
          message: [
            `Cannot install ${entry.name}: the installer "${head}" was not found on PATH.`,
            `command: ${cmd}`,
            'Install the installer itself first (pip / npm / brew / winget …), then retry.',
          ].join('\n'),
          detail: { command: cmd, installer: head, environment: env0 },
        };
      }
      if (!result.ok) {
        return {
          ok: false,
          message: `install failed (exit ${result.code ?? 'n/a'}${result.timedOut ? ', timed out' : ''}):\n${tail}`,
          detail: { command: cmd, result },
        };
      }

      // Verify: the entry point must resolve now, otherwise "install succeeded"
      // is just the installer talking.
      const env2 = await api.detectEnvironment({ force: true });
      const find2 = await makeResolver();
      const resolved = find2(entry.entry_point);
      const ok = Boolean(resolved);
      return {
        ok,
        message: ok
          ? `Installed ${entry.name}. ${entry.entry_point} is now at ${resolved}.`
          : `Installer reported success, but ${entry.entry_point} is still not on PATH — it may be installed into a directory outside PATH. Check ${env2.python?.path ?? 'your python'} Scripts dir.`,
        detail: { command: cmd, result, resolved, environment: env2 },
      };
    },
  });

  // -- run ------------------------------------------------------------------

  reg({
    name: 'cli_anything_run',
    description:
      'Run an installed CLI harness and return its real output. This is the workhorse: pass the harness name and its own '
      + 'arguments. No shell is involved, so pipes, redirection and && are not available — run the tool twice instead.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Registry name, e.g. "mermaid".' },
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments passed verbatim to the CLI.' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000, description: 'Kill after this long. Defaults to the plugin config.' },
        maxBytes: { type: 'integer', minimum: 512, maximum: 1048576, description: 'Per-stream output cap, kept from the tail.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 620_000,
    async execute(args = {}, exec) {
      const name = String(args.name ?? '').trim();
      if (!name) return { ok: false, message: 'name is empty.' };
      const reg2 = await api.loadRegistry();
      const entry = api.findEntry(reg2.clis ?? [], name);
      if (!entry) return { ok: false, message: `No CLI named "${name}" in the registry.` };

      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || defaultTimeout, 1000), 600_000);
      const cap = Math.min(Math.max(Number(args.maxBytes) || maxBytes, 512), 1_048_576);

      // Same environment the installer used: a CLI that landed in a directory we
      // had to discover (Python Scripts, Git cmd) must also be startable from
      // here, or install succeeds and run still cannot find it.
      const env0 = await api.detectEnvironment();
      const find = await makeResolver();
      const resolved = find(entry.entry_point);

      const result = await api.run(resolved || entry.entry_point, argv, {
        timeoutMs,
        maxBytes: cap,
        env: childEnvWith(env0),
        signal: exec?.signal,
      });

      if (result.notFound) {
        const probe = await api.probeRequirements(entry);
        return {
          ok: false,
          message: [
            `${entry.entry_point} was not found on PATH — ${entry.name} is not installed (or lives outside PATH).`,
            `install: ${entry.install_cmd}`,
            formatProbe(probe),
          ].join('\n'),
          detail: { entry: entry.name, probe },
        };
      }

      const out = block(result.stdout, cap);
      const err = block(result.stderr, Math.min(cap, 3000));
      const lines = [];
      if (out && out !== '(no output)') lines.push(out);
      if (err && err !== '(no output)') lines.push('', '--- stderr ---', err);
      if (!lines.length) lines.push('(the command produced no output)');
      if (result.timedOut) lines.push('', `[killed after ${timeoutMs} ms]`);
      else if (!result.ok) lines.push('', `[exit code ${result.code ?? 'n/a'}]`);

      return {
        ok: result.ok,
        message: lines.join('\n'),
        detail: {
          entry: entry.name,
          argv,
          exitCode: result.code,
          timedOut: result.timedOut,
          truncated: result.truncated,
          durationMs: result.durationMs,
        },
      };
    },
  });

  // -- status ---------------------------------------------------------------

  reg({
    name: 'cli_anything_status',
    description:
      'Report which registry CLIs are actually usable on this machine right now — entry point resolved AND requirements met. '
      + 'This is the tool the upstream cli-hub lacks: it probes instead of echoing the requires string.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Check one CLI instead of all installed ones.' },
        all: { type: 'boolean', description: 'Probe every registry entry, not just installed ones. Slow. Default false.' },
      },
      additionalProperties: false,
    },
    output: plainOutput,
    timeoutMs: 120_000,
    async execute(args = {}) {
      const reg2 = await api.loadRegistry();
      const all = reg2.clis ?? [];
      if (!all.length) {
        return { ok: false, message: 'The registry is empty — no cache and the network fetch failed.' };
      }

      const one = String(args.name ?? '').trim();
      // Same resolver as install/run: an entry point that landed in a dir we
      // discovered (Python Scripts, Git cmd) is installed, even though it is not
      // on PATH. Checking PATH alone reported "No registry CLI is installed" for
      // a machine where run() worked.
      const find = await makeResolver();
      const candidates = one
        ? [api.findEntry(all, one)].filter(Boolean)
        : args.all
          ? all
          : all.filter((e) => find(e.entry_point));

      if (!candidates.length) {
        return one
          ? { ok: false, message: `No CLI named "${one}" in the registry.` }
          : {
            ok: false,
            message: `No registry CLI is installed on this machine (checked ${all.length} entries). Install one with cli_anything_install, or pass all:true to see every entry's verdict.`,
          };
      }

      // Probe with a small pool. `all: true` means 100+ entries, each a
      // `whichSync` plus a possible 1.5 s TCP connect — serialised that is
      // minutes, and it blows the tool's own timeout once the registry grows.
      const rows = await mapLimit(candidates, 8, async (e) => {
        const probe = await api.probeRequirements(e);
        // `needs-api-key` is a category, not a diagnosis: the probe cannot see
        // a value, so it returns that verdict even when the variable is set.
        // `checks` carries the part it does know — an entry whose key is
        // present can be run right now and does not belong in BLOCKED.
        const keySatisfied = probe.verdict === 'needs-api-key'
          && (probe.checks ?? []).some((check) => check.ok);
        return {
          name: e.name,
          installed: Boolean(find(e.entry_point)),
          verdict: probe.verdict,
          requires: e.requires,
          runnable: probe.verdict === 'ready' || keySatisfied,
        };
      });

      const usable = rows.filter((r) => r.installed && r.runnable);
      const blocked = rows.filter((r) => r.installed && !r.runnable);
      const missing = rows.filter((r) => !r.installed);

      const lines = [];
      lines.push(`${rows.length} checked — ${usable.length} usable, ${blocked.length} installed but blocked, ${missing.length} not installed.`);
      if (usable.length) {
        lines.push('', 'USABLE');
        for (const r of usable) lines.push(`- ${r.name}`);
      }
      if (blocked.length) {
        lines.push('', 'INSTALLED BUT BLOCKED');
        for (const r of blocked) lines.push(`- ${r.name} — ${VERDICT_LABEL[r.verdict] ?? r.verdict}${r.requires ? ` (requires: ${clip(r.requires, 60)})` : ''}`);
      }
      if (missing.length) {
        lines.push('', 'NOT INSTALLED');
        for (const r of missing) lines.push(`- ${r.name}`);
      }
      return {
        ok: true,
        message: lines.join('\n'),
        detail: { rows, list: lines.join('\n'), registrySource: reg2.source, stale: reg2.stale },
      };
    },
  });

  return disposers;
}
