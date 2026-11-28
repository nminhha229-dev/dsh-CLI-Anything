# dsh-cli-anything

CLI-Anything's `cli-hub` registry, registered as native DeepSeek Harness tools.

[CLI-Anything](https://github.com/HKUDS/CLI-Anything) converts GUI software into stateful, agent-drivable CLIs and publishes more than a hundred of them through `cli-hub`. This package brings that registry into DSH: six tools with typed arguments, and an actual check of whether a harness will run on this machine.

## Why not another skill

Upstream already supports eight hosts 鈥?Claude Code, Cursor, Codex, OpenCode, Pi, Hermes, Reasonix, Qoder 鈥?and every one of those adapters is a skill: the model reads a `SKILL.md`, composes a shell command, and parses whatever comes back.

DSH has a real tool system, so this package registers the registry as tools instead. The model calls `cli_anything_run` with typed arguments; the host owns timeouts, output truncation and rendering. It is not a fork: no upstream Python is vendored or modified, and a harness installed through these tools is the same harness every other host gets.

The repo does contain one `SKILL.md`. It is a routing card for the DSH skill layer 鈥?which tool to call, in what order, when to stop using the registry 鈥?not the integration mechanism.

## Install

`dsh plugin` forwards its arguments to pnpm inside the profile directory, so any spec pnpm accepts works. From the repository:

```bash
dsh plugin --profile desktop add git+https://github.com/nminhha229-dev/dsh-CLI-Anything.git
```

From a local checkout:

```bash
dsh plugin --profile desktop add ./path/to/dsh-cli-anything
```

If the package lives in a subdirectory of a larger repository, point pnpm at that directory rather than the repository root 鈥?clone it and use the local form above, or add the `#path:` suffix pnpm documents for git dependencies.

Adding the dependency is only half the job: DSH also has to *load* it. `plugin_manager` `install_bundle` does both steps (it records the package in the profile's `dsh.profile.bundles`); a bare `dsh plugin add` leaves the package installed but unloaded.

There are no hard requirements to install the plugin itself: `cli_anything_list`, `search`, `info` and `status` are pure Node and read the registry directly. Python matters only when you actually install or run a harness:

- **Python 3.10+ and pip** 鈥?needed by `cli_anything_install` and by every harness it installs, because a cli-hub harness is a Python package. `cli_anything_info` tells you when it is missing.
- **git** 鈥?needed only when the entry's `install_cmd` is a `pip install git+...` line, which is the common case upstream. `cli_anything_install` detects the missing git and stops with the exact fix instead of attempting a partial install.

## Tools

| Tool | Arguments | What it does |
|---|---|---|
| `cli_anything_list` | `category?`, `source?`, `limit?` (50) | List registry entries, grouped by category |
| `cli_anything_search` | `query`, `limit?` (20) | Case-insensitive substring search over name, display name, description, category |
| `cli_anything_info` | `name` | Entry details, install command, and a local dependency verdict |
| `cli_anything_install` | `name`, `dryRun?` | Run the entry's install command, then verify the entry point resolves |
| `cli_anything_run` | `name`, `args?`, `timeoutMs?`, `maxBytes?` | Run an installed harness; returns stdout, stderr and exit code |
| `cli_anything_status` | `name?` | Which entries resolve to a real executable here, and whether their dependencies are met |

Every tool returns the same envelope: `{ ok, message, detail? }`. `message` is the short line the user sees; `detail` is the structured payload. `cli_anything_run` puts the real output in `message` 鈥?the point is that the model never has to guess what the CLI printed.

## What this adds over cli-hub

**`info` and `status` probe the machine.** Upstream `cli-hub info` echoes the raw `requires` string. Here it is parsed and checked, and the answer is one of:

- `ready` 鈥?nothing beyond the harness itself
- `missing-deps` 鈥?a command listed in `requires` is not on PATH
- `needs-api-key` 鈥?`requires` names an environment variable (e.g. `MINIMAX_API_KEY`) that is unset
- `needs-service` 鈥?`requires` names a local endpoint that refuses a TCP connection within 1.5 s
- `unknown` 鈥?the string could not be parsed; it is echoed back rather than guessed

A wrong `ready` is worse than an honest `unknown`, so unparseable requirements are never turned into an invented dependency.

**Registry lookup never throws.** Resolution order: upstream's own cache files in `~/.cli-hub/` (one-hour TTL), then the two GitHub Pages registry endpoints with a 15 s timeout, then any stale cache, then a bundled snapshot. If everything fails you get an empty list instead of an exception.

**Runs are bounded.** `spawn` without a shell, 120 s default timeout, `SIGTERM` then `SIGKILL`, and stdout/stderr each tail-truncated to 16 KB with a marker 鈥?the end is where errors usually are.

## Architecture

```text
DSH agent
  鈹? cli_anything_list 路 search 路 info 路 install 路 run 路 status
  鈻?lib/tools.js        registers the six tools on ctx.tools
  鈹?  鈹溾攢鈹€ lib/registry.js   cache 鈫?network 鈫?stale cache 鈫?bundled snapshot
  鈹溾攢鈹€ lib/detect.js     PATH / env / TCP probes, used by info and status
  鈹斺攢鈹€ lib/runner.js     spawn(shell:false) 路 timeout 路 tail truncation
        鈹?        鈻?  installed harness entry point (cli-anything-<name>)
```

## Development

```bash
node --test test/
```

Node 20+. Tests never hit the network.

Plugin config keys and defaults:

| Key | Default |
|---|---|
| `cliHubPath` | `''` (auto-detect via PATH); point it at a `cli-hub` executable to satisfy that requirement directly |
| `pythonPath` | `''` (auto-detect); point it at an interpreter to use it instead of the PATH scan |
| `registryTtlMs` | `3600000` |
| `defaultTimeoutMs` | `120000` |
| `maxOutputBytes` | `16384` |

## License and credits

Apache-2.0. Upstream CLI-Anything is Apache-2.0, copyright HKUDS, The University of Hong Kong. This package is an additive host adapter 鈥?no upstream file is modified or vendored. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the exact scope.

Thanks to the CLI-Anything authors for the registry, the harness format, and the build methodology this adapter depends on.
