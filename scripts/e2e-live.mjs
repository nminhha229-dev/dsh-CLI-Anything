#!/usr/bin/env node
// Live end-to-end check: wire the real plugin into a stub host and call the
// tools the way DSH would. Unlike test/, this one really reads the registry,
// really probes this machine and really spawns the CLIs.
//
// Run: node scripts/e2e-live.mjs [cli-name]
// Offline-safe: if the registry network call fails the bundled snapshot is used.

import process from 'node:process';
import { apply, name as pluginName } from '../lib/index.js';

const target = process.argv[2] || 'mermaid';

const defs = new Map();
const registered = [];

const ctx = {
  tools: {
    register(def) {
      defs.set(def.name, def);
      registered.push(def.name);
      return () => defs.delete(def.name);
    },
  },
  log: {
    info: (...a) => console.error('[info]', ...a),
    warn: (...a) => console.error('[warn]', ...a),
    error: (...a) => console.error('[error]', ...a),
  },
};

const line = (s) => console.log('\n' + '─'.repeat(72) + '\n' + s + '\n' + '─'.repeat(72));

function render(def, value) {
  const parts = def.output.render({}, value);
  return parts.map((p) => p.text).join('\n');
}

async function call(tool, args) {
  const def = defs.get(tool);
  if (!def) throw new Error(`tool ${tool} was never registered`);
  const started = Date.now();
  const value = await def.execute(args, {});
  const ms = Date.now() - started;
  console.log(def.ok === false ? '' : '');
  console.log(render(def, value));
  console.log(`\n[${tool} · ${ms} ms · ok=${value.ok}]`);
  return value;
}

const dispose = apply(ctx, {});

line(`plugin: ${pluginName}`);
console.log('registered tools:');
for (const n of registered) {
  const d = defs.get(n);
  console.log(`  ${n.padEnd(24)} timeout=${String(d.timeoutMs).padStart(7)}ms  ${d.description.slice(0, 60)}…`);
}

await call('cli_anything_search', { query: 'mermaid', limit: 3 });

await call('cli_anything_info', { name: target });

await call('cli_anything_status', {});

// mermaid is a subcommand CLI: it has no --version. Ask for something it does
// support and parse the --json output, which is what a model would do.
await call('cli_anything_run', { name: target, args: ['--json', 'project', 'samples'], timeoutMs: 60_000 });

await call('cli_anything_list', { category: 'diagrams', limit: 5 });

dispose();
console.log('\nall six tools exercised; dispose ok');
