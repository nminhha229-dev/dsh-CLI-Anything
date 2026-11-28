# Architecture & Module Contract

This file is the frozen contract between modules. Implement against it; do not change
export names or payload shapes without updating this file first.

## Why this plugin exists

`CLI-Anything` turns GUI software into agent-drivable CLIs and ships a registry of 100+
ready-made harnesses (`cli-hub`). Every existing host adapter (Claude Code, Cursor,
Codex, OpenCode, Pi, Hermes, Reasonix, Qoder) is a **skill**: the model reads
`SKILL.md` and shells out by itself.

DSH has a real tool system. So this plugin does not ship another `SKILL.md` — it
**registers the registry as structured tools**. The model calls `cli_anything_run`
with typed arguments instead of composing a shell line, and the host can render,
timeout and truncate the result.

On top of that it adds one thing the original `cli-hub` cannot do: **`status` probes
the local machine** and tells you whether an installed harness is actually usable here
(`requires: "melt"` -> is `melt` on PATH?).

## Module map

```
lib/
  index.js     export const name; export function apply(ctx, config)   [core]
  registry.js  export async function loadRegistry(opts)                [data layer]
  detect.js    export async function detectEnvironment()               [data layer]
  runner.js    export async function run(cmd, args, opts)              [exec layer]
  tools.js     export function registerTools(ctx, api)                 [tool layer]
```

`index.js` wires the other three together and passes a single `api` object into
`registerTools`. Nothing else imports `lib/tools.js`.

## `lib/registry.js`

```js
/**
 * @returns {Promise<{
 *   clis: CliEntry[],
 *   categories: string[],
 *   fetchedAt: number,          // epoch ms of the data we ended up using
 *   stale: boolean,             // true when we served a cache older than ttl
 *   source: 'cache' | 'network' | 'bundled'
 * }>}
 */
export async function loadRegistry(opts = {})
```

`opts`: `{ forceRefresh?: boolean, ttlMs?: number }`. Default `ttlMs` = `3_600_000`.

Resolution order (must not be reordered):

1. `~/.cli-hub/registry_cache.json` + `~/.cli-hub/public_registry_cache.json`.
   Both are `{ "_cached_at": <epoch seconds float>, "data": { "clis": [...] } }`.
   **A slot only counts when it parses to at least one entry**, and the step is only
   taken when *both* slots are present and fresh; then return `source: 'cache'`,
   `stale: false`. A cache that parses to zero entries — a poisoned file, or an
   upstream `{"error":"rate limited"}` written by an older version — falls through
   instead of answering "the registry is empty".
2. Network: `https://hkuds.github.io/CLI-Anything/registry.json` and
   `.../public_registry.json`, 15 s timeout each. Each half falls back to its own
   cache when it fails; the result records what every half actually returned in
   `perSource` (`network` / `cache(stale)` / `unavailable`). A 200 that parses to zero
   entries is not an answer: it neither counts as a hit nor overwrites the cache file.
   On success return `source:'network'` and refresh the cache files (best effort — a
   write failure must not throw).
3. (Removed: the stale-cache step was the same computation as step 2's per-half
   fallback, and it could only run when step 2 had already produced nothing.)
4. Bundled snapshot at `lib/fallback-registry.json` -> `source: 'bundled'`, `stale: true`.

If both networks fail and no cache exists, return `{ clis: [], categories: [], ... }`
rather than throwing.

### `CliEntry`

Shape is the upstream one, plus `_source`:

```js
{
  name: string,            // "mermaid"
  display_name: string,    // "Mermaid"
  version: string,         // "1.0.0"
  description: string,
  requires: string | null, // raw upstream string, do NOT normalise here
  homepage: string | null,
  source_url: string | null,
  install_cmd: string,     // "pip install git+https://...#subdirectory=mermaid/agent-harness"
  entry_point: string,     // "cli-anything-mermaid"
  skill_md: string | null,
  category: string,        // "diagrams"
  contributors: { name: string, url: string }[],
  _source: 'harness' | 'public'
}
```

Merge rule: harness first, then public, concatenated in that order (same as upstream).
Do not dedupe — a name may legitimately exist twice with different `_source`.

Helper exports from the same file:

```js
export function searchEntries(clis, query)   // case-insensitive over name/display_name/description/category
export function findEntry(clis, name)        // case-insensitive exact match; harness wins over public
```

## `lib/detect.js`

```js
/**
 * @returns {Promise<{
 *   platform: 'win32' | 'darwin' | 'linux' | string,
 *   python: { ok: boolean, path: string | null, version: string | null },
 *   pip:    { ok: boolean },
 *   git:    { ok: boolean, path: string | null, version: string | null },
 *   cliHub: { ok: boolean, path: string | null, version: string | null },
 *   pathEntries: string[]
 * }>}
 */
export async function detectEnvironment(opts = {})
```

- Everything is `ok: false` instead of throwing when a probe fails.
- Resolve executables by walking `process.env.PATH` **and** the platform-specific
  extras: on Windows also try `%LOCALAPPDATA%\Programs\Python\*\python.exe`,
  `%APPDATA%\Python\*\Scripts`, and `~/AppData/Roaming/Python`;
  `python`/`python3`/`py`, `pip`/`pip3`, `git`, `cli-hub`.
- `version` is the first line of `<exe> --version` stdout+stderr, trimmed, max 120 chars.
- Cache the result in-module for 60 s.

Also export:

```js
/**
 * Probe the *requirements* string of a CliEntry against the local machine.
 * @returns {Promise<{
 *   verdict: 'ready' | 'missing-deps' | 'needs-api-key' | 'needs-service' | 'unknown',
 *   notes: string[],          // human lines, already platform-aware
 *   checks: { label: string, ok: boolean, hint: string }[]
 * }>}
 */
export async function probeRequirements(entry)
```

Rules for `probeRequirements` (this is the differentiator — keep it honest):

| `requires` value | verdict | how |
|---|---|---|
| `null` / `""` / `"nothing"` | `ready` | — |
| matches `^[A-Z][A-Z0-9_]*$` (`MINIMAX_API_KEY`) | `needs-api-key` | check `process.env[that]`; note the var name |
| contains `running at` / `localhost:` / `localhost` / `127.0.0.1` | `needs-service` | TCP connect 1.5 s to the host:port parsed out of the string |
| `apt install X` / bare command names | `missing-deps` or `ready` | resolve each comma-split token's first word on PATH |
| anything else | `unknown` | echo the string back, say we could not verify |

Never invent a dependency. If we cannot parse it, return `unknown` — a wrong `ready`
is worse than an honest `unknown`.

`needs-api-key` is a **category, not a diagnosis**: the probe can only see whether the
variable is set, never whether the value is valid. So `verdict: 'needs-api-key'` is
returned even when the variable *is* set; `checks[].ok` and the note carry that
distinction. Callers must not translate the verdict into "installing it is pointless" —
`tools.js` words it as "the key looks set" vs "an install does not make it callable"
based on `checks`, and `skills/cli-anything/SKILL.md` says the same thing.

Platform note: when a hint contains `apt install`, and `platform === 'win32'`, replace
the hint with `install the matching desktop app (Windows has no apt)`. Do not tell a
Windows user to run apt.

## `lib/runner.js`

```js
/**
 * @returns {Promise<{
 *   ok: boolean,             // exit code 0
 *   code: number | null,     // null when killed by signal/timeout
 *   signal: string | null,
 *   stdout: string,          // truncated
 *   stderr: string,          // truncated
 *   truncated: boolean,
 *   durationMs: number,
 *   timedOut: boolean
 * }>}
 */
export async function run(cmd, args, opts = {})
```

`opts`: `{ cwd?, timeoutMs = 120_000, maxBytes = 16_384, env?, signal?, input? }`.

Hard requirements:

- `child_process.spawn` with `shell: false`. Never build a shell string.
- On timeout: `SIGTERM`, then `SIGKILL` after 3 s. Set `timedOut: true`, `ok: false`.
- Truncate `stdout`/`stderr` to `maxBytes` **each** and set `truncated: true`, keeping
  the **tail** (the end is where the error usually is) and prefixing the kept text with
  `[truncated, kept last N of M bytes]\n`.
- Honour `opts.signal` (an `AbortSignal`) — abort kills the child the same way.
- ENOENT on spawn -> `{ ok:false, code:null, stderr:'<cmd> not found on PATH', ... }`,
  do not throw.
- **Windows batch shims.** `npm`/`pnpm`/`yarn`/`cli-hub` install `<name>.cmd`, and `spawn`
  cannot execute one: Windows resolves only `.exe`, and Node ≥ 20.12.2 raises `EINVAL`
  (not `ENOENT`) for a batch file spawned without a shell. A `.cmd`/`.bat` target is
  therefore routed through `%ComSpec% /d /s /c "<quoted line>"` with
  `windowsVerbatimArguments: true` — the arguments are quoted here, so Node must not
  re-quote what `cmd` is about to parse. A missing `.cmd` is still reported as
  `notFound: true` (checked before spawning), because `cmd.exe` would otherwise start
  fine and exit 1 with an error on stderr.
- Never reject. Every failure is represented in the returned object.

Also export a small helper used by tools:

```js
export function whichSync(name)  // absolute path or null, PATH + PATHEXT on win32
```

## `lib/tools.js`

```js
export function registerTools(ctx, api)   // returns a disposer array
```

`api` is built in `index.js`:

```js
api = {
  loadRegistry(opts),      // from registry.js
  detectEnvironment(opts), // from detect.js
  probeRequirements(entry),
  run(cmd, args, opts),    // from runner.js
  config                   // resolved plugin config
}
```

Registration API (verified against `dsh-mcp-connector/lib/tools.js:766`
`ctx.tools.register(def)`):

```js
const dispose = ctx.tools.register({
  name: 'cli_anything_list',
  description: '...',
  parameters: { type: 'object', properties: {...}, required: [...], additionalProperties: false },
  output: { schema: {...}, render(args, value) { return [{ type: 'text', text: String(value.message ?? '') }] } },
  timeoutMs: 120_000,               // optional
  async execute(args, exec) { return { ok: true, message: '...', detail: {...} }; }
});
```

Result envelope (identical for every tool, so the host renders them the same way):

```js
{ ok: boolean, message: string, detail?: object }
```

`message` must be short, human, and complete on its own — it is what the user sees.
`detail` is structured and may be large.

### The six tools

| tool | args | does |
|---|---|---|
| `cli_anything_list` | `{ category?, source?, limit?=50 }` | list entries, grouped by category |
| `cli_anything_search` | `{ query, limit?=20 }` | substring search over 4 fields |
| `cli_anything_info` | `{ name }` | entry + `probeRequirements` verdict + install command |
| `cli_anything_install` | `{ name, dryRun?=false }` | run `install_cmd`; on git-less machines stop and report the fix (never a partial install) |
| `cli_anything_run` | `{ name, args?, timeoutMs?, maxBytes? }` | run `entry_point` with args, return stdout/stderr |
| `cli_anything_status` | `{ name? }` | which entries resolve to a real executable here, and whether deps are met |

`cli_anything_run` is the one that matters. Its `message` must contain the actual
output, not a summary — the whole point is that the model never has to guess what the
CLI printed.

### `cli_anything_install` behaviour

1. Resolve `entry` from the registry. Unknown name -> `ok: false` with the 3 closest.
2. Parse `install_cmd` **before** anything else, dry run included: the head must be a
   known installer, the *verb* must be that installer's install action
   (`INSTALLER_VERBS` — `npm exec`, `pnpm dlx`, `go run`, `npm publish`, `pip download`
   are refused), every flag that redirects the installer at arbitrary content is
   refused in all three spellings (`--flag value`, `--flag=value`, `-fVALUE`), and a
   package must be named **after** the verb. A dry run reports the verdict it would
   get for real (`would be accepted` / `would be REFUSED`) — a dry run that green-lights
   what a real run refuses is worse than none.
3. If `git.ok === false` and `install_cmd` starts with `pip install git+`:
   return `ok: false` with the exact fix: install git
   (`winget install --id Git.Git -e` on Windows) **or** ask for the tree-API fallback.
   Do not silently attempt a partial install.
4. Otherwise run the parsed `argv` through `run()` with a 600 s timeout — never a shell.
   The installer itself is resolved first (`whichSync`), so a missing installer is
   reported as such instead of as a bare `spawn ENOENT`.
5. After a successful install, re-run `detectEnvironment({ force: true })` and check the
   entry point with the same directory set the child got (`extraPathDirs` + PATH);
   `ok` only when the entry point now resolves. Searching bare PATH here is what made a
   working `pip install` report "still not on PATH" for `%APPDATA%\Python\…\Scripts`.

`cli_anything_run` and `cli_anything_status` use the same directory set, so "installed"
means one thing everywhere.

## Config

`cordis.patch.yml` supplies the defaults; `config` reaches `apply(ctx, config)`.

```yaml
cliHubPath: ''        # '' = auto-detect via PATH; a real file answers the `cli-hub` requirement
pythonPath: ''        # '' = auto-detect; a real file is used instead of the PATH scan
registryTtlMs: 3600000
defaultTimeoutMs: 120000
maxOutputBytes: 16384
```

## Testing

`node --test test/`. No test may hit the network: `loadRegistry` must accept an
injected `fetchImpl`, and `detectEnvironment` must accept an injected `probe`.
Both injection points exist only for tests — keep them undocumented in `README.md`
but real in the signature.

## Non-goals

- No client-side UI. This is a host-only plugin.
- No re-implementation of the 7-phase build pipeline. That stays in
  `cli-anything-plugin/HARNESS.md`; `skills/cli-anything/SKILL.md` points at it.
- No vendoring of upstream Python code.
