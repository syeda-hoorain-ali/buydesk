// Guards the platform limits and the "agents prepare, people decide" rule (FR-25, FR-26).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACTIONS, MCP_ACTIONS, MCP_TOOL_KEYS } from '../../src/forge/actionCatalog.ts';

test('12 agent actions, 7 MCP twins, 7 MCP tools', () => {
  assert.equal(ACTIONS.length, 12);
  assert.equal(MCP_TOOL_KEYS.length, 7);
  assert.equal(MCP_ACTIONS.length, 7);
  assert.ok(MCP_TOOL_KEYS.every((k) => k.endsWith('-mcp')));
});

test('no MCP tool can submit, approve, reject, order or receive (FR-26)', () => {
  const forbidden = ['submit-request', 'decide-request', 'create-purchase-order', 'record-receipt', 'add-quote'].flatMap((k) => [k, `${k}-mcp`]);
  for (const key of forbidden) assert.ok(!MCP_TOOL_KEYS.includes(key), `${key} must not be an MCP tool`);
});

test('platform limits: <=10 inputs, flat types, key under 64 chars, only allowed input types', () => {
  for (const a of [...ACTIONS, ...MCP_ACTIONS]) {
    assert.ok(Object.keys(a.inputs).length <= 10, `${a.key} has too many inputs`);
    assert.ok(a.key.length < 64);
    for (const d of Object.values(a.inputs)) assert.ok(['string', 'integer', 'number', 'boolean'].includes(d.type));
  }
});

test('write actions that spend or decide require confirm', () => {
  for (const key of ['submit-request', 'decide-request', 'create-purchase-order']) {
    assert.equal(ACTIONS.find((a) => a.key === key).inputs.confirm.required, true);
  }
});

test('generated manifest matches the catalog (run npm run build:manifest if this fails)', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  for (const a of ACTIONS) assert.match(manifest, new RegExp(`- key: ${a.key}\\b`));
  const mcpBlock = manifest.split('rovo:mcp:')[1].split('action:')[0];
  for (const k of MCP_TOOL_KEYS) assert.match(mcpBlock, new RegExp(`- ${k}\\b`));
  assert.ok(!/submit-request/.test(mcpBlock));
});

test('manifest scopes: read:permission:jira (permission checks) and no read:group:jira', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  const scopes = manifest.split(/^\s*scopes:\s*$/m)[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  assert.ok(scopes.includes('read:permission:jira'));
  assert.ok(!scopes.includes('read:group:jira'));
});

test('every action and MCP twin handler is exported by src/forge/index.ts', () => {
  // Read the source instead of importing it: importing would start the Forge runtime.
  const source = readFileSync(new URL('../../src/forge/index.ts', import.meta.url), 'utf8');
  const exported = new Set([...source.matchAll(/export const (\w+)\s*=/g)].map((m) => m[1]));
  for (const a of [...ACTIONS, ...MCP_ACTIONS]) assert.ok(exported.has(a.method), `${a.method} is not exported`);
  // The manifest function handlers must point at the same names.
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  for (const a of MCP_ACTIONS) assert.match(manifest, new RegExp(`handler: forge/index\\.${a.method}\\b`));
});

test('add-request-line accepts an optional clientRequestId (FR-27)', () => {
  const entry = ACTIONS.find((a) => a.key === 'add-request-line');
  assert.equal(entry.inputs.clientRequestId.type, 'string');
  assert.equal(entry.inputs.clientRequestId.required, false);
});

test('draft-request: Rovo has a separate justification, the MCP twin has clientLabel', () => {
  const rovo = ACTIONS.find((a) => a.key === 'draft-request').inputs;
  const mcp = MCP_ACTIONS.find((a) => a.key === 'draft-request-mcp').inputs;
  assert.ok(rovo.justification && !rovo.clientLabel);
  assert.ok(mcp.clientLabel && !mcp.justification);
  assert.match(rovo.description.description, /Not the reason/);
});
