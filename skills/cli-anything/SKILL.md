---
name: cli-anything
description: "Use when the user wants a command-line interface for a GUI application, wants an application driven by an agent, wants to know which CLI-Anything harnesses are usable on this machine, or wants to install or run a cli-hub CLI. Triggers include: 'control <app> from the terminal', 'is there a CLI for <app>', 'turn this software into a CLI', 'cli-hub', 'install a cli', 'run the mermaid/blender/ffmpeg harness', or any task where GUI software must be driven without clicking."
---

# CLI-Anything on DSH

CLI-Anything converts GUI software into stateful, agent-drivable CLIs. Each converted application is a **harness**: a Click CLI with one-shot subcommands, a REPL fallback, `--json` output, and session state. `cli-hub` is upstream's registry of ready-made harnesses.

On DSH the registry is exposed as six tools. Call the tools; do not shell out to `cli-hub` yourself — the tools own lookup, install, timeouts, truncation and error reporting.

## Which tool

| Goal | Tool |
|---|---|
| Browse what exists, optionally by category | `cli_anything_list` |
| Find a harness by keyword (video, diagram, 3d…) | `cli_anything_search` |
| Decide whether a harness is usable **here** | `cli_anything_info` |
| Install it | `cli_anything_install` |
| Run it | `cli_anything_run` |
| Audit the whole machine | `cli_anything_status` |

## Order of operations

1. **Find the name.** `cli_anything_search` first; `cli_anything_list` when browsing. Never invent a harness name — if search comes back empty, say the registry has nothing matching.
2. **Check before installing.** `cli_anything_info { name }` returns the entry, the install command, and a local verdict:
   - `ready` — install and go.
   - `missing-deps` — a required command is not on PATH. Report the hint; do not install a system binary on your own.
   - `needs-api-key` — the probe cannot confirm a usable key offline: either the named variable is unset, or it is set but a value cannot be checked without calling the API. Tell the user which variable; the CLI stays inert without a working key. Do not say installing it was pointless.
   - `needs-service` — the local endpoint it expects is not answering. The service has to be started first.
   - `unknown` — the requirements could not be parsed. Say so; do not promise it will work.
3. **Install.** `cli_anything_install { name, dryRun: true }` shows the command and verdict without running anything; then call it for real. If git is missing and the entry installs via `pip install git+...`, the tool stops and returns the exact fix (on Windows: `winget install --id Git.Git -e`) plus the tree-API fallback route. Do not try to work around it with a hand-built partial install.
4. **Run.** `cli_anything_run { name, args: [...] }`. Pass `--json` when the harness supports it and parse that — plain output mixes progress lines with results. The tool's `message` contains the real stdout/stderr, so read it instead of re-running the command just to see the output.
5. **Verify with an artifact.** For exporters and renderers, success means a file on disk: check it exists and its size is sane. Exit code 0 alone is not proof.

## When to leave the registry behind

No harness fits, or the existing one is missing commands the user needs → build one with upstream's 7-phase pipeline. Read the methodology before writing any code:

```text
cli-anything-plugin/HARNESS.md        (in the upstream repo HKUDS/CLI-Anything)
```

The phases: analyze the software's scripting surface, design the command groups and state model, implement the Click CLI over the real backend, test (`TEST.md`, core tests, end-to-end), document, generate the harness's own `SKILL.md`, publish/register.

Before starting a build, state the cost honestly — upstream's own limits:

- **Strong model required.** The pipeline is tuned for Claude Opus 4.6 / Sonnet 4.6 and GPT-5.4 class models. Weaker models produce harnesses that need heavy repair.
- **Source code required.** With only a compiled binary, coverage and quality drop sharply.
- **Multiple refine passes required.** One run rarely finishes a harness.

Do not reimplement the application; wrap its real executable or scripting interface.

## Known harness behaviour

- **`session undo` does not survive across invocations.** Each command is a fresh process; the undo stack is in memory. `undo_depth` reads `0` and `undo` says there is nothing to undo. Undo/redo only works inside one REPL session.
- **Rendering may call a remote service.** Some diagram harnesses render server-side (mermaid via mermaid.ink); `--dry-run` avoids the network hit.
- **`--json` is the only reliable parse target.** Plain text output is for humans.

## Reporting

When you report back, include: the target software, harness name and version, the `requires` verdict, the commands you ran, artifacts produced with their sizes, and any backend or dependency limitation you hit. If the registry was unreachable and you fell back to a stale or bundled snapshot, say that too.
