// The caller's identity must come only from the platform context (second argument).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callerFromContext, pickDeclaredInputs } from '../../src/forge/actions.js';
import { ACTIONS } from '../../src/forge/actionCatalog.js';

test('identity comes only from context.principal.accountId', () => {
  assert.equal(callerFromContext({ principal: { accountId: 'abc' } }), 'abc');
  assert.equal(callerFromContext({}), null);
  assert.equal(callerFromContext(undefined), null);
  assert.equal(callerFromContext({ accountId: 'evil' }), null); // not a trusted field
  assert.equal(callerFromContext({ principal: { accountId: '' } }), null);
});

test('undeclared inputs are dropped (accountId, context, source, ...)', () => {
  const entry = ACTIONS.find((a) => a.key === 'get-request-status');
  const input = pickDeclaredInputs(entry, { requestNo: 'BD-1', accountId: 'victim', context: { accountId: 'x' }, source: 'panel' });
  assert.deepEqual(input, { requestNo: 'BD-1' });
});

// ---- End-to-end through the real exported handlers with a stubbed service ----
import { handlers, mcpHandlers, setServicesLoader } from '../../src/forge/actions.js';
import { ACTIONS, MCP_ACTIONS } from '../../src/forge/actionCatalog.js';
import { METHOD_NAMES } from '../../src/service/index.js';

test('every handler (agent and MCP twin) maps to a real service method', () => {
  for (const a of [...ACTIONS, ...MCP_ACTIONS]) {
    assert.ok(METHOD_NAMES.includes(a.serviceMethod ?? a.method), `${a.key} -> ${a.serviceMethod ?? a.method} is not a service method`);
  }
});

test('MCP twin calls the service with source mcp, agent action with source rovo', async () => {
  const calls = [];
  const stub = new Proxy({}, { get: (_, method) => async (ctx, input) => { calls.push({ method, ctx, input }); return { ok: true, data: { fine: true } }; } });
  setServicesLoader(async () => stub);
  const context = { principal: { accountId: '712020:04c6c8a2-a2e7-41f9-bf0e-7183c4ed5968' } };
  const mcp = await mcpHandlers.checkPolicyMcp({ costCenter: 'DES', totalAmount: 10, accountId: 'victim' }, context);
  const rovo = await handlers.checkPolicy({ costCenter: 'DES', totalAmount: 10 }, context);
  assert.equal(mcp.ok, true);
  assert.equal(rovo.ok, true);
  assert.deepEqual(calls.map((c) => [c.method, c.ctx.source]), [['checkPolicy', 'mcp'], ['checkPolicy', 'rovo']]);
  assert.equal(calls[0].ctx.accountId, '712020:04c6c8a2-a2e7-41f9-bf0e-7183c4ed5968');
  assert.equal(calls[0].input.accountId, undefined);
  // No platform principal: refused before any service call.
  const refused = await mcpHandlers.checkPolicyMcp({ costCenter: 'DES', totalAmount: 10 }, {});
  assert.equal(refused.ok, false);
  assert.equal(calls.length, 2);
});
