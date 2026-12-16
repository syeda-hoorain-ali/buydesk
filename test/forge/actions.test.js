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
