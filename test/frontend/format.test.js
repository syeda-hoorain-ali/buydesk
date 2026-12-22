import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFilters, chartRows, commentRequired, describeAction, describeError, formatDate, formatMoney,
  parseAmount, sourceMeta, stateMeta, stepStatusText,
} from '../../src/frontend/shared/format.ts';
import { buildActionCall, cancelNeedsReason, toResult, validateQuote, validateReceipt } from '../../src/frontend/shared/actions.ts';
import { normalizeStatus, outstandingQty, sortApprovals } from '../../src/frontend/shared/normalize.ts';

test('formatMoney formats currency and handles blanks', () => {
  assert.equal(formatMoney(1250, 'USD', 'en-US'), '$1,250.00');
  assert.equal(formatMoney(null), '-');
  assert.equal(formatMoney('abc'), '-');
  assert.equal(formatMoney(5, 'NOT_A_CODE', 'en-US'), '5.00 NOT_A_CODE');
});

test('formatDate keeps date-only values on the same calendar day', () => {
  assert.match(formatDate('2026-03-05', 'en-US'), /Mar 5, 2026/);
  assert.equal(formatDate(null), '-');
  assert.equal(formatDate('garbage'), 'garbage');
});

test('stateMeta and sourceMeta always give an icon or label, never colour alone', () => {
  assert.equal(stateMeta('APPROVED').text, '✔ Approved');
  assert.match(stateMeta('NOPE').text, /NOPE/);
  assert.equal(sourceMeta('panel').label, 'Person');
  assert.equal(sourceMeta('mcp').label, 'MCP');
  assert.match(stepStatusText('done'), /Approved/);
});

test('describeError always includes the code', () => {
  assert.equal(describeError({ code: 'FORBIDDEN', message: 'No.' }).text, 'No. (FORBIDDEN)');
  assert.match(describeError(null).text, /UNKNOWN/);
});

test('commentRequired follows FR-15 and the over-budget rule', () => {
  assert.equal(commentRequired('reject', false), true);
  assert.equal(commentRequired('request_changes', false), true);
  assert.equal(commentRequired('approve', false), false);
  assert.equal(commentRequired('approve', true), true);
});

test('describeAction restates number, total and effect', () => {
  const d = describeAction('submit', { requestNo: 'BD-0009', total: 6250, currency: 'USD', budget: { overBudget: true, amountOver: 1750, after: -1750 } });
  assert.match(d.title, /BD-0009/);
  assert.ok(d.lines.some((l) => l.includes('BD-0009') && l.includes('6,250')));
  assert.ok(d.lines.some((l) => l.startsWith('Effect:')));
  assert.ok(d.lines.some((l) => l.includes('over the remaining budget')));
});

test('buildFilters drops empty values', () => {
  assert.deepEqual(buildFilters({ state: 'DRAFT', source: '', requester: '  ', from: null, to: '2026-01-01' }), { state: 'DRAFT', to: '2026-01-01' });
});

test('chartRows makes long-form rows and clamps remaining at zero', () => {
  const rows = chartRows([{ code: 'D', name: 'Design', spent: 10, committed: 5, remaining: -3 }]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[2], { costCenter: 'Design (D)', series: 'Remaining', amount: 0 });
});

test('parseAmount', () => {
  assert.equal(parseAmount('1,250.50'), 1250.5);
  assert.ok(Number.isNaN(parseAmount('12a')));
  assert.ok(Number.isNaN(parseAmount('')));
});

test('toResult normalises resolver output', () => {
  assert.deepEqual(toResult({ ok: true, data: 1 }), { ok: true, data: 1 });
  assert.equal(toResult({ ok: false, error: { code: 'X', message: 'm' } }).error.code, 'X');
  assert.equal(toResult(undefined).error.code, 'EMPTY_RESPONSE');
  assert.deepEqual(toResult({ a: 1 }), { ok: true, data: { a: 1 } });
});

test('buildActionCall maps actions to service methods without identity', () => {
  assert.deepEqual(buildActionCall('submit', 'BD-1', { selectedQuoteId: 'q1' }), { method: 'submitRequest', payload: { requestNo: 'BD-1', confirm: true, selectedQuoteId: 'q1' } });
  assert.deepEqual(buildActionCall('reject', 'BD-1', { comment: ' no ' }).payload, { requestNo: 'BD-1', decision: 'reject', comment: 'no', confirm: true });
  assert.equal(buildActionCall('create_po', 'BD-1').method, 'createPurchaseOrder');
  assert.throws(() => buildActionCall('bogus', 'BD-1'));
  for (const a of ['submit', 'approve', 'create_po']) assert.equal('accountId' in buildActionCall(a, 'BD-1').payload, false);
});

test('validateQuote and validateReceipt', () => {
  assert.deepEqual(Object.keys(validateQuote({ vendor: '', total: '0', deliveryDays: '1.5' })).sort(), ['deliveryDays', 'total', 'vendor']);
  assert.deepEqual(validateQuote({ vendor: 'A', total: '1,200', deliveryDays: '14' }), {});
  assert.ok(validateReceipt({ quantity: '0' }, 5));
  assert.ok(validateReceipt({ quantity: '6' }, 5));
  assert.equal(validateReceipt({ quantity: '5' }, 5), null);
});

test('normalizeStatus tolerates a sparse payload', () => {
  const s = normalizeStatus({ request: { requestNo: 'BD-1', lines: [{ lineNo: 1 }] } });
  assert.equal(s.lines.length, 1);
  assert.deepEqual(s.quotes, []);
  assert.equal(s.currency, 'USD');
  assert.equal(normalizeStatus(null).activity.length, 0);
  assert.equal(normalizeStatus({ activity: Array.from({ length: 15 }, (_, i) => i) }).activity.length, 10);
});

test('sortApprovals and outstandingQty', () => {
  assert.deepEqual(sortApprovals([{ step: 2 }, { step: 1 }]).map((a) => a.step), [1, 2]);
  assert.equal(outstandingQty({ quantity: 5, received: 2 }), 3);
  assert.equal(outstandingQty({ ordered: 5, received: 9 }), 0);
});

test('cancel sends the reason, required only for APPROVED/ORDERED', () => {
  assert.deepEqual(buildActionCall('cancel', 'BD-1').payload, { requestNo: 'BD-1', confirm: true });
  assert.deepEqual(buildActionCall('cancel', 'BD-1', { comment: ' budget cut ' }).payload, { requestNo: 'BD-1', confirm: true, reason: 'budget cut' });
  assert.equal(cancelNeedsReason('APPROVED'), true);
  assert.equal(cancelNeedsReason('ORDERED'), true);
  // The requester withdrawing before approval needs no reason.
  for (const s of ['DRAFT', 'PENDING_APPROVAL', 'CHANGES_REQUESTED']) assert.equal(cancelNeedsReason(s), false);
});

test('personOf prefers server names and falls back to the accountId', async () => {
  const { personOf } = await import('../../src/frontend/shared/format.ts');
  assert.deepEqual(personOf({ approverName: 'Omar', approver: { accountId: 'a1', displayName: null } }, 'approver'), { name: 'Omar', accountId: 'a1' });
  assert.deepEqual(personOf({ requester: { accountId: 'r1', displayName: 'Maya' } }, 'requester'), { name: 'Maya', accountId: 'r1' });
  assert.deepEqual(personOf({ actor: 'acc-9' }, 'actor'), { name: null, accountId: 'acc-9' });
  assert.deepEqual(personOf({ actorName: ' ', actor: null }, 'actor'), { name: null, accountId: null });
  assert.deepEqual(personOf(null, 'actor'), { name: null, accountId: null });
});

// Live test: the match block showed "Ordered US$1.00, Received US$1.00" for
// quantity 1 of a US$2,000 line. Quantities are unit counts, values are money.
test('match block keeps quantities as units and values as money', async () => {
  const { formatQuantity, matchTexts } = await import('../../src/frontend/shared/format.ts');
  assert.equal(formatQuantity(1), '1 unit');
  assert.equal(formatQuantity(12), '12 units');
  assert.equal(formatQuantity(null), '-');
  const t = matchTexts({ ordered: 1, received: 1, orderedValue: 2000, receivedValue: 2000, variance: 0 }, 'USD', 'en-US');
  assert.equal(t.quantities, 'Ordered 1 unit, received 1 unit');
  assert.equal(t.orderedValue, '$2,000.00');
  assert.equal(t.receivedValue, '$2,000.00');
  assert.equal(t.variance, '$0.00');
});

test('budget effect label follows the service effect; quote hint only while editable', async () => {
  const { budgetEffectText, showsQuoteHint } = await import('../../src/frontend/shared/format.ts');
  assert.equal(budgetEffectText({ effect: 'pending' }).label, 'Remaining after this request');
  assert.match(budgetEffectText({ effect: 'included' }).label, /included/);
  assert.equal(budgetEffectText({ effect: 'none' }), null);
  assert.equal(showsQuoteHint('DRAFT'), true);
  assert.equal(showsQuoteHint('CHANGES_REQUESTED'), true);
  for (const s of ['APPROVED', 'CLOSED', 'PENDING_APPROVAL', 'ORDERED']) assert.equal(showsQuoteHint(s), false);
});

test('a cost center without a budget never reads "Within budget"', async () => {
  const { budgetStatusText } = await import('../../src/frontend/shared/format.ts');
  assert.equal(budgetStatusText(null), '⚠ No budget set');
  assert.equal(budgetStatusText(undefined), '⚠ No budget set');
  assert.equal(budgetStatusText(-1), '✖ Over budget');
  assert.equal(budgetStatusText(0), '✔ Within budget');
});

test('Edit dialog: a cleared vendor reaches the server, a cleared need-by date is refused', async () => {
  const { buildEditFields, validateEdit } = await import('../../src/frontend/shared/actions.ts');
  const form = { title: ' Laptops ', needBy: '2026-12-30', justification: '' };
  const line = { lineNo: 1, quantity: '5', unitPrice: '1250', vendor: ' ' };
  // JSON is what really crosses the bridge: an undefined vendor would vanish here.
  const sent = JSON.parse(JSON.stringify(buildEditFields(form, [line])));
  assert.deepEqual(sent.lines, [{ lineNo: 1, quantity: 5, unitPrice: 1250, vendor: '' }]);
  assert.equal(sent.title, 'Laptops');
  assert.equal(validateEdit(form, [line], true), null);
  assert.match(validateEdit({ ...form, needBy: '' }, [line], true), /need-by date is required/);
  assert.equal(validateEdit({ ...form, needBy: '' }, [line], false), null);
  assert.match(validateEdit(form, [{ ...line, quantity: '0' }], true), /whole quantity/);
});
