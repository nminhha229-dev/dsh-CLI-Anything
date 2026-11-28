# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [0.1.2] - 2026-11-28

### Fixed

- **A hung fetch can no longer kill the process before its timeout fires.** The timeout timer was `unref()`d. When it is the only live handle — exactly the case on a bare Linux CI runner — the event loop drains and the process exits with code 13 while the promise is still pending, which surfaces as `cancelledByParent` / `Promise resolution is still pending but the event loop has already resolved` and takes every later test in the same file down with it. The timer now holds the loop open, as a pending wait must.
- **Regression test for the case that hid it.** `a hung fetch is bounded even when the timeout is the only live handle` re-runs the scenario inside a deliberately empty child process, so no ambient handle can mask the bug; reintroducing the `unref()` fails it with `exit=13`. Locally on Windows all 133 tests were green because the test runner kept other handles open — the defect only ever appeared on Linux.

## [0.1.1] - 2026-11-28

### Fixed

- **Install commands are validated by verb, not just by executable.** `npm exec`, `pnpm dlx`, `yarn dlx`, `go run` turn an approved installer into a general-purpose package runner, and `npm publish` / `pip download` move data outward. `parseInstallCommand` now requires the installer's own install action (`INSTALLER_VERBS`), and the "is a package named?" check looks *after* the verb instead of accepting the verb itself.
- **Refused flags are refused in every spelling.** `--registry=…`, `--target=…`, `--prefix=…`, `-fhttps://…`, `-rhttps://…` were all accepted by the old equality check; the matcher now covers `--flag value`, `--flag=value` and glued short options. Short aliases of refused long flags are refused too: `-t` (`--target`), `-C` (`--config-settings`) and `-e` (`--editable`) walked straight through a list that only spelled out the long forms.
- **Dry runs run the validation.** `dryRun: true` returned `ok: true` for commands a real run would refuse; it now reports `would be accepted` / `would be REFUSED` and nothing is executed either way.
- **Windows: `.cmd`/`.bat` harnesses can actually run.** `npm`, `pnpm`, `yarn` and `cli-hub` ship `.cmd` shims, which `spawn` cannot start (`EINVAL` on Node ≥ 20.12.2, not `ENOENT`). They are routed through `%ComSpec% /d /s /c` with the arguments quoted for `cmd`; a missing shim is still reported as `notFound`.
- **The installer is resolved before it is spawned.** A bare `npm`/`pip` that only exists as `.cmd` or only in a discovered non-PATH directory is no longer reported as "not found on PATH".
- **One directory set everywhere.** `install` verification, `run` and `status` now resolve the entry point with the same `extraPathDirs` + PATH set the child process gets. A `pip install` that lands a console script in `%APPDATA%\Python\…\Scripts` no longer reports "still not on PATH", and `status` no longer says nothing is installed while `run` works.
- **An empty cache is not a hit.** A cache that parses to zero entries — or a `200` carrying `{"error":"rate limited"}` — no longer answers "the registry is empty": the bundled snapshot is reached, and a good cache file is not overwritten with `[]`.
- **Both registry halves are independent.** A single fresh cache slot used to satisfy the freshness check (single-element `every`), so the missing half went unfetched for a whole TTL. `perSource` now names every slot, including `unavailable`, and `stale` is no longer reported as `false` when it is not.
- **The plugin no longer overwrites an edited skill.** `publishSkill` promised to leave local edits alone but rewrote the file whenever the text differed. It now records the SHA-256 of what it published in `.published.json` and only overwrites while the target still matches that copy.
- **`pythonPath` and `cliHubPath` are actually used.** Both were accepted in `cordis.patch.yml` and documented in the READMEs while nothing read them: `pythonPath` now wins over the PATH scan (when it names a real file), and `cliHubPath` answers a `cli-hub` requirement.
- **Clearer `needs-api-key` wording.** The verdict is a category, not a diagnosis: `info` now distinguishes "the key looks set" from "an install does not make it callable" instead of saying installing is pointless.

## [0.1.0] - 2026-11-28

### Added

- Six DSH tools over the cli-hub registry: `cli_anything_list`, `cli_anything_search`, `cli_anything_info`, `cli_anything_install`, `cli_anything_run`, `cli_anything_status`. All return the same `{ ok, message, detail? }` envelope.
- Registry resolution: upstream cache files in `~/.cli-hub/` (1 h TTL) → GitHub Pages endpoints (15 s timeout) → stale cache → bundled snapshot. Lookup never throws.
- Local dependency probing for `requires`: PATH lookup for commands, environment-variable check for API keys, 1.5 s TCP probe for local endpoints. Verdicts: `ready`, `missing-deps`, `needs-api-key`, `needs-service`, `unknown`. Unparseable requirements stay `unknown` rather than becoming an invented dependency.
- Bounded execution: `spawn` without a shell, 120 s default timeout, `SIGTERM` → `SIGKILL`, stdout/stderr tail-truncated to 16 KB each.
- Install flow with `dryRun`, unknown-name suggestions, a stop-and-explain path when git is missing for `pip install git+...` entries, and entry-point verification after install.
- `skills/cli-anything/SKILL.md` routing card for the DSH skill layer, with a pointer to upstream's 7-phase build pipeline.
- Packaging: Apache-2.0 license, NOTICE describing the additive scope, English and Chinese READMEs.
