// Forge limits schema changes per installation; the migration must ride out the 429 instead of crashing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureMigrated, resetMigrationState, MigrationPendingError, isRateLimit } from '../../src/db/migrate.js';

function runnerFailing(times) {
  let calls = 0;
  return {
    calls: () => calls,
    enqueue() {},
    async run() {
      calls += 1;
      if (calls <= times) throw Object.assign(new Error('Failed to execute migration'), { cause: { code: 'RATE_LIMIT_EXCEEDED', responseDetails: { status: 429 } } });
      return [];
    },
  };
}

test('rate-limit errors are recognised', () => {
  assert.equal(isRateLimit({ cause: { code: 'RATE_LIMIT_EXCEEDED' } }), true);
  assert.equal(isRateLimit(new Error('boom')), false);
});

test('a rate limit is retried until it clears', async () => {
  resetMigrationState();
  const runner = runnerFailing(2);
  await ensureMigrated(runner, { budgetMs: 1000, waitMs: 1 });
  assert.equal(runner.calls(), 3);
});

test('when time runs out the caller gets a friendly pending error, then fails fast', async () => {
  resetMigrationState();
  const runner = runnerFailing(99);
  await assert.rejects(ensureMigrated(runner, { budgetMs: 5, waitMs: 10 }), MigrationPendingError);
  const before = runner.calls();
  await assert.rejects(ensureMigrated(runner, { budgetMs: 5, waitMs: 10 }), { code: 'MIGRATING' });
  assert.equal(runner.calls(), before); // backoff: no new database calls
  resetMigrationState();
});

test('other errors are not swallowed', async () => {
  resetMigrationState();
  const runner = { enqueue() {}, async run() { throw new Error('syntax error'); } };
  await assert.rejects(ensureMigrated(runner, { budgetMs: 100, waitMs: 1 }), /syntax error/);
  resetMigrationState();
});
