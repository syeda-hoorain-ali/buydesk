import test from 'node:test';
import assert from 'node:assert/strict';
import { availableActions, canCompare, deriveViewer } from '../../src/frontend/shared/buttons.ts';
import { parseList, setupProgress, validateCostCenters, validateCurrencyStep, validatePolicyStep, validateProjectStep, validateRolesStep, buildPolicyPayload } from '../../src/frontend/shared/adminForm.ts';

const requester = { isRequester: true };
const approver = { isOpenStepApprover: true };
const proc = { isProcurement: true };
const fin = { isFinance: true };
const admin = { isAdmin: true };

test('spec 9.1 button matrix', () => {
  assert.deepEqual(availableActions('DRAFT', requester), ['edit', 'add_quote', 'submit', 'cancel']);
  assert.deepEqual(availableActions('DRAFT', approver), []);
  assert.deepEqual(availableActions('DRAFT', proc), []);
  assert.deepEqual(availableActions('PENDING_APPROVAL', requester), ['edit', 'cancel']);
  assert.deepEqual(availableActions('PENDING_APPROVAL', approver), ['approve', 'reject', 'request_changes']);
  assert.deepEqual(availableActions('PENDING_APPROVAL', proc), []);
  assert.deepEqual(availableActions('CHANGES_REQUESTED', requester), ['edit', 'add_quote', 'resubmit', 'cancel']);
  assert.deepEqual(availableActions('APPROVED', requester), []);
  assert.ok(availableActions('APPROVED', proc).includes('create_po'));
  assert.ok(availableActions('APPROVED', fin).includes('create_po'));
  assert.deepEqual(availableActions('ORDERED', proc), ['record_receipt']);
  assert.deepEqual(availableActions('PARTIALLY_RECEIVED', fin), ['record_receipt']);
  assert.deepEqual(availableActions('RECEIVED', fin), ['accept_variance']);
  assert.deepEqual(availableActions('RECEIVED', admin), ['accept_variance']);
  assert.deepEqual(availableActions('RECEIVED', proc), []);
});

test('terminal states and missing viewer give no buttons', () => {
  for (const s of ['REJECTED', 'CLOSED', 'CANCELLED']) assert.deepEqual(availableActions(s, { ...requester, ...fin, ...admin }), []);
  assert.deepEqual(availableActions('DRAFT', null), []);
});

test('requester who is also an approver never gets approve in DRAFT', () => {
  assert.ok(!availableActions('DRAFT', { isRequester: true, isOpenStepApprover: true }).includes('approve'));
});

test('canCompare needs two quotes', () => {
  assert.equal(canCompare(1), false);
  assert.equal(canCompare(2), true);
});

test('deriveViewer prefers the server viewer block, falls back to ids', () => {
  const status = {
    request: { requester: { accountId: 'u1' } },
    approvals: [{ status: 'done', approver: { accountId: 'u9' } }, { status: 'open', approver: { accountId: 'u2' } }],
  };
  const v1 = deriveViewer(status, { accountId: 'u1', isAdmin: false });
  assert.equal(v1.isRequester, true);
  assert.equal(v1.isOpenStepApprover, false);
  const v2 = deriveViewer(status, { accountId: 'u2', isAdmin: true });
  assert.equal(v2.isOpenStepApprover, true);
  assert.equal(v2.isAdmin, true);
  const v3 = deriveViewer({ ...status, viewer: { isRequester: false, isProcurement: true } }, { accountId: 'u1' });
  assert.equal(v3.isRequester, false);
  assert.equal(v3.isProcurement, true);
});

test('admin validators', () => {
  assert.deepEqual(validateProjectStep({ projectKey: 'PROC', workType: 'Task' }), []);
  assert.equal(validateProjectStep({ projectKey: '1', workType: '' }).length, 2);
  assert.deepEqual(validateCurrencyStep({ code: 'usd', periodType: 'quarter', firstPeriod: '2026-01-01' }), []);
  assert.equal(validateCurrencyStep({ code: 'US', periodType: 'week', firstPeriod: 'x' }).length, 3);
  const cc = { code: 'D', name: 'Design', ownerAccountId: 'u', budget: '100' };
  assert.deepEqual(validateCostCenters([cc]), []);
  assert.ok(validateCostCenters([cc, { ...cc }]).some((m) => m.includes('twice')));
  assert.ok(validateCostCenters([]).length);
  const pol = { financeAbove: '5000', executiveAbove: '25000', twoQuotesAbove: '2000', threeQuotesAbove: '10000', needByWarnDays: '7', duplicateWindowDays: '7', securityCategories: 'Software, SaaS' };
  assert.deepEqual(validatePolicyStep(pol), []);
  assert.ok(validatePolicyStep({ ...pol, executiveAbove: '100' }).length);
  assert.deepEqual(buildPolicyPayload(pol).securityCategories, ['Software', 'SaaS']);
  assert.equal(buildPolicyPayload(pol).financeAbove, 5000);
  assert.deepEqual(validateRolesStep({ procurementGroup: 'proc', defaultFinanceAccountId: 'u', reminderHours: '48', matchTolerancePct: '2' }), []);
  assert.equal(validateRolesStep({ procurementGroup: '', defaultFinanceAccountId: '', reminderHours: '0', matchTolerancePct: '200' }).length, 4);
  assert.deepEqual(parseList(' a, b ,,c'), ['a', 'b', 'c']);
});

test('setupProgress lists missing steps', () => {
  const p = setupProgress({ project: true, currency: true });
  assert.equal(p.done, 2);
  assert.equal(p.complete, false);
  assert.deepEqual(p.missing, ['Cost centers', 'Policy', 'Roles']);
  assert.equal(setupProgress({ project: true, currency: true, costCenters: true, policy: true, roles: true }).complete, true);
});

test('admin payloads: cleared optionals are "", budget carries its period, preview needs > 0, seed accounts', async () => {
  const f = await import('../../src/frontend/shared/adminForm.ts');
  const cc = f.buildCostCentersPayload([{ code: ' design ', name: 'Design ', ownerAccountId: 'o1', financeAccountId: '', groups: 'a, b', budget: '12,000', period: '2027-Q1' }]);
  assert.deepEqual(cc, { costCenters: [{ code: 'DESIGN', name: 'Design', ownerAccountId: 'o1', financeAccountId: '', groups: ['a', 'b'], budget: { period: '2027-Q1', amount: 12000 } }] });
  assert.equal(f.buildCostCentersPayload([{ code: 'X', name: 'X', ownerAccountId: 'o', groups: '', budget: '1' }]).costCenters[0].budget.period, '');
  const roles = f.buildRolesPayload({ procurementGroup: 'proc', financeGroup: '', defaultFinanceAccountId: 'f', securityAccountId: undefined, executiveAccountId: null, reminderHours: '48', matchTolerancePct: '2' });
  assert.equal(roles.financeGroup, '');
  assert.equal(roles.securityAccountId, '');
  assert.equal(roles.executiveAccountId, '');
  assert.ok(Object.values(roles).every((v) => v !== undefined));
  assert.equal(f.validatePreviewAmount('0'), 'Enter an amount above 0.');
  assert.equal(f.validatePreviewAmount('abc'), 'Enter an amount above 0.');
  assert.equal(f.validatePreviewAmount('1,500'), null);
  assert.deepEqual(f.buildSeedPayload({ requester: 'r', finance: '', procurement: ' p ' }), { accounts: { requester: 'r', procurement: 'p' } });
  assert.deepEqual(f.buildSeedPayload({}), { accounts: {} });
});
