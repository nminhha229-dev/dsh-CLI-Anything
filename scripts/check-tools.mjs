#!/usr/bin/env node
/**
 * Static validation of every tool definition.
 *
 * We cannot boot a DSH host in CI, so instead we hand registerTools() a stub
 * context that records definitions instead of installing them, then assert the
 * shape of each one. This catches the mistakes that would otherwise only show
 * up when a real host tries to register the plugin: duplicate names, a missing
 * renderer, a schema that is not an object, a tool with no description.
 */

import { registerTools } from '../lib/tools.js';

const problems = [];
const seen = new Set();

const stubCtx = {
  tools: {
    register(def) {
      const where = def?.name ?? '(unnamed)';
      if (!def || typeof def !== 'object') {
        problems.push(`${where}: definition is not an object`);
        return () => {};
      }
      if (typeof def.name !== 'string' || !def.name.trim()) {
        problems.push(`${where}: name must be a non-empty string`);
      } else {
        if (!/^[a-z][a-z0-9_]*$/.test(def.name)) problems.push(`${where}: name should be snake_case`);
        if (seen.has(def.name)) problems.push(`${where}: duplicate tool name`);
        seen.add(def.name);
      }
      if (typeof def.description !== 'string' || def.description.trim().length < 20) {
        problems.push(`${where}: description is missing or too short to be useful to a model`);
      }
      if (def.parameters?.type !== 'object') {
        problems.push(`${where}: parameters.type must be 'object'`);
      }
      if (def.parameters && def.parameters.additionalProperties !== false) {
        problems.push(`${where}: parameters.additionalProperties should be false so unknown args are rejected`);
      }
      if (!def.output || typeof def.output !== 'object') {
        problems.push(`${where}: output envelope is missing`);
      } else {
        if (def.output.schema?.type !== 'object') problems.push(`${where}: output.schema.type must be 'object'`);
        if (typeof def.output.render !== 'function') problems.push(`${where}: output.render must be a function`);
        else {
          // The renderer must survive a minimal value without throwing.
          try {
            const rendered = def.output.render({}, { ok: true, message: 'probe' });
            if (!Array.isArray(rendered) || !rendered.length || rendered[0]?.type !== 'text') {
              problems.push(`${where}: output.render must return [{ type:'text', text }]`);
            }
          } catch (error) {
            problems.push(`${where}: output.render threw on a minimal value — ${error?.message ?? error}`);
          }
        }
      }
      if (typeof def.execute !== 'function') {
        problems.push(`${where}: execute must be a function`);
      }
      if (def.timeoutMs !== undefined && (typeof def.timeoutMs !== 'number' || def.timeoutMs <= 0)) {
        problems.push(`${where}: timeoutMs must be a positive number when present`);
      }
      return () => {};
    },
  },
};

// Every api member is a stub that must never be called: this script only
// inspects definitions, it never executes a tool.
const notCalled = (what) => () => {
  throw new Error(`check-tools: api.${what} was called during validation — validation must stay static`);
};
const stubApi = {
  config: { defaultTimeoutMs: 120_000, maxOutputBytes: 16_384 },
  loadRegistry: notCalled('loadRegistry'),
  detectEnvironment: notCalled('detectEnvironment'),
  probeRequirements: notCalled('probeRequirements'),
  searchEntries: () => [],
  findEntry: () => null,
  run: notCalled('run'),
  whichSync: () => null,
};

let disposers;
try {
  disposers = registerTools(stubCtx, stubApi);
} catch (error) {
  console.error(`check-tools: registerTools threw — ${error?.message ?? error}`);
  process.exit(1);
}

const expected = [
  'cli_anything_list',
  'cli_anything_search',
  'cli_anything_info',
  'cli_anything_install',
  'cli_anything_run',
  'cli_anything_status',
];

for (const name of expected) {
  if (!seen.has(name)) problems.push(`missing tool: ${name}`);
}
if (!Array.isArray(disposers)) {
  problems.push('registerTools must return an array of disposers');
} else if (disposers.length !== seen.size) {
  problems.push(`registerTools returned ${disposers.length} disposers for ${seen.size} tools`);
}

if (problems.length) {
  console.error(`check-tools: ${problems.length} problem(s)\n`);
  for (const p of problems) console.error(`  · ${p}`);
  process.exit(1);
}

console.log(`check-tools: ${seen.size} tools, all well-formed`);
