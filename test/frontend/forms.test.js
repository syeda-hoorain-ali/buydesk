// Pure helpers behind the live-test fixes: empty date filters, submit
// pre-checks, error reasons in dialogs, the current budget period and the
// demo-mode payload. The admin payload builders must keep the typed text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFilters, dateOrEmpty, errorReasons, submitChecks } from '../../src/frontend/shared/format.ts';
import { normalizeStatus } from '../../src/frontend/shared/normalize.ts';
import {
  DEMO_MODE_LABEL, buildCostCentersPayload, buildDemoModePayload, buildRolesPayload, currentPeriodLabel,
} from '../../src/frontend/shared/adminForm.ts';

test('dateOrEmpty keeps real dates only, so empty From/To filters stay empty', () => {
  assert.equal(dateOrEmpty('2026-12-01'), '2026-12-01');
  for (const bad of ['', null, undefined, 'NaN', '1993-02-18T00:00', 0, '2026-1-1']) assert.equal(dateOrEmpty(bad), '');
  // An untouched filter form sends no from/to at all.
  assert.deepEqual(buildFilters({ state: '', from: dateOrEmpty(undefined), to: dateOrEmpty('') }), {});
});

test('submitChecks lists blockers and warnings and blocks while any rule is unmet', () => {
  const status = normalizeStatus({
    policy: {
      violations: [{ rule: 'R-ESCALATE', message: 'The owner approver is the requester and nobody higher can take over; ask an admin.' }],
      warnings: [{ rule: 'R6', message: 'The need-by date is only 3 day(s) away.' }],
    },
  });
  const checks = submitChecks(status);
  assert.equal(checks.blocked, true);
  assert.match(checks.blockers[0], /nobody higher/);
  assert.deepEqual(checks.warnings, ['The need-by date is only 3 day(s) away.']);
  assert.deepEqual(submitChecks(normalizeStatus({})), { blockers: [], warnings: [], blocked: false });
});

test('errorReasons reads the violations a refused submit carries', () => {
  const err = { code: 'VALIDATION', message: 'BD-0007 cannot be submitted yet: ...', details: { violations: [{ rule: 'R5', message: 'Needs 2 quotes.' }, { rule: 'R6', message: 'Past date.' }] } };
  assert.deepEqual(errorReasons(err), ['Needs 2 quotes.', 'Past date.']);
  assert.deepEqual(errorReasons({ code: 'FORBIDDEN', message: 'no' }), []);
  assert.deepEqual(errorReasons(null), []);
});

test('normalizeStatus carries the demo-mode flag (false unless exactly true)', () => {
  assert.equal(normalizeStatus({ demoMode: true }).demoMode, true);
  assert.equal(normalizeStatus({ demoMode: 'yes' }).demoMode, false);
  assert.equal(normalizeStatus({}).demoMode, false);
});

test('currentPeriodLabel follows the install period type', () => {
  const dec17 = new Date('2026-12-17T10:00:00Z');
  assert.equal(currentPeriodLabel('quarter', dec17), '2026-Q4');
  assert.equal(currentPeriodLabel('month', dec17), '2026-12');
  assert.equal(currentPeriodLabel('quarter', new Date('2027-01-01T00:00:00Z')), '2027-Q1');
});

test('demo mode payload and label', () => {
  assert.deepEqual(buildDemoModePayload(true), { step: 'demoMode', payload: { enabled: true } });
  assert.deepEqual(buildDemoModePayload('true'), { step: 'demoMode', payload: { enabled: false } });
  assert.match(DEMO_MODE_LABEL, /^Demo mode: lets one person play every role/);
  assert.match(DEMO_MODE_LABEL, /turns off segregation-of-duties checks/);
});

test('payload builders send exactly what was typed (rows carry a uid the server never sees)', () => {
  const payload = buildCostCentersPayload([
    { uid: 'row-1', code: ' proc ', name: 'Procurement', ownerAccountId: 'acc-1', financeAccountId: '', groups: 'a, b', budget: '1,000', period: '2026-Q4', saved: true },
  ]);
  assert.deepEqual(payload, {
    costCenters: [{ code: 'PROC', name: 'Procurement', ownerAccountId: 'acc-1', financeAccountId: '', groups: ['a', 'b'], budget: { period: '2026-Q4', amount: 1000 } }],
  });
  const roles = buildRolesPayload({ procurementGroup: 'buydesk-procurement', financeGroup: '', defaultFinanceAccountId: 'acc-2', reminderHours: '48', matchTolerancePct: '2' });
  assert.equal(roles.procurementGroup, 'buydesk-procurement');
  assert.equal(roles.reminderHours, 48);
  assert.equal(roles.financeGroup, '');
});
