// The resolver must construct under Node ESM interop (the Forge bundler once handed us a wrapped module).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResolver, UI_METHODS } from '../../src/forge/resolvers.js';

test('buildResolver constructs and returns a handler function', () => {
  const handler = buildResolver();
  assert.equal(typeof handler, 'function');
  assert.ok(UI_METHODS.includes('getSetupStatus'));
});
