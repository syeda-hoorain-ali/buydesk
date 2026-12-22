// Run with: npm test   (uses Node's built-in test runner, no extra packages)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as d from '../src/domain/index.ts';

const TODAY = '2026-12-16';
const NEED_BY = d.addDays(TODAY, 14);

// Seed data from spec section 3: Design budget 20,000 (cents below).
const seed = [
  { requestNo: 'BD-0001', status: 'CLOSED', totalMinor: 360000 },
  { requestNo: 'BD-0002', status: 'CLOSED', totalMinor: 240000 },
  { requestNo: 'BD-0003', status: 'CLOSED', totalMinor: 170000 },
  { requestNo: 'BD-0004', status: 'CLOSED', totalMinor: 350000 },
  { requestNo: 'BD-0005', status: 'APPROVED', totalMinor: 130000 },
  { requestNo: 'BD-0006', status: 'ORDERED', totalMinor: 300000 },
  { requestNo: 'BD-0007', status: 'DRAFT', totalMinor: 90000 },
  { requestNo: 'BD-0008', status: 'REJECTED', totalMinor: 220000 },
];

test('money converts without float drift', () => {
  assert.equal(d.toMinor(1250.5), 125050);
  assert.equal(d.toMinor('19.99'), 1999);
  assert.equal(d.fromMinor(125050), 1250.5);
  assert.equal(d.formatMoney(625000), '$6,250.00');
  assert.throws(() => d.toMinor(NaN));
});

test('periodFor finds the quarter and month', () => {
  assert.deepEqual(d.periodFor('2026-12-16'), { start: '2026-10-01', end: '2026-12-31', label: '2026-Q4' });
  assert.equal(d.periodFor('2027-02-10', 'month').end, '2027-02-28');
});

test('AC-01 budget: Design 20,000 budget, 11,200 spent, 4,300 committed, 4,500 remaining', () => {
  const s = d.budgetStatus(2_000_000, seed);
  assert.equal(s.spentMinor, 1_120_000);
  assert.equal(s.committedMinor, 430_000);
  assert.equal(s.remainingMinor, 450_000);
  const impact = d.requestImpact(s, 625_000);
  assert.equal(impact.overBudget, true);
  assert.equal(impact.amountOverMinor, 175_000);
});

test('FR-08 committed excludes the request being evaluated', () => {
  const s = d.budgetStatus(2_000_000, seed, { excludeRequestNo: 'BD-0006' });
  assert.equal(s.committedMinor, 130000);
});

test('partial receipt moves received value to spent, rest stays committed', () => {
  const s = d.sumRequests([{ requestNo: 'X', status: 'PARTIALLY_RECEIVED', totalMinor: 1000, receivedMinor: 600 }]);
  assert.deepEqual(s, { spentMinor: 600, committedMinor: 400 });
});

test('AC-01 policy: 6,250 over budget needs owner + finance and two quotes', () => {
  const p = d.evaluatePolicy({ totalMinor: 625_000, overBudget: true, quoteCount: 0, needBy: NEED_BY, today: TODAY });
  assert.deepEqual(p.steps, ['owner', 'finance']);
  assert.equal(p.quotesRequired, 2);
  assert.equal(p.overrideNoteRequired, true);
  assert.equal(p.violations[0].rule, 'R5'); // AC-03: submit blocked, fewer than two quotes
});

test('policy tiers: 3 quotes above 10,000, executive above 25,000, security for SaaS', () => {
  const p = d.evaluatePolicy({ totalMinor: 3_000_000, overBudget: false, category: 'SaaS', quoteCount: 3, needBy: NEED_BY, today: TODAY });
  assert.deepEqual(p.steps, ['owner', 'security', 'finance', 'executive']);
  assert.equal(p.quotesRequired, 3);
  assert.equal(p.violations.length, 0);
});

test('R6 need-by: past blocks, under 7 days warns; R7 duplicate warns', () => {
  const past = d.evaluatePolicy({ totalMinor: 100, overBudget: false, needBy: '2026-12-01', today: TODAY });
  assert.equal(past.violations[0].rule, 'R6');
  const soon = d.evaluatePolicy({ totalMinor: 100, overBudget: false, needBy: d.addDays(TODAY, 3), today: TODAY, duplicateOf: { requestNo: 'BD-0002' } });
  assert.equal(soon.violations.length, 0);
  assert.deepEqual(soon.warnings.map((w) => w.rule), ['R6', 'R7']);
});

test('approval chain escalates when the approver is the requester', () => {
  const approvers = { owner: 'omar', finance: 'sana' };
  const ok = d.resolveApprovalChain(['owner', 'finance'], approvers, 'maya');
  assert.deepEqual(ok.chain.map((c) => c.approverId), ['omar', 'sana']);
  const esc = d.resolveApprovalChain(['owner', 'finance'], approvers, 'omar');
  assert.deepEqual(esc.chain.map((c) => c.approverId), ['sana']);
  const stuck = d.resolveApprovalChain(['owner', 'finance'], approvers, 'sana');
  assert.deepEqual(stuck.chain.map((c) => c.approverId), ['omar']); // finance step escalates: nobody higher
  assert.equal(stuck.violations.length, 1);
});

test('state machine: legal and illegal moves, terminal states', () => {
  assert.equal(d.transition('DRAFT', 'SUBMIT'), 'PENDING_APPROVAL');
  assert.equal(d.transition('APPROVED', 'CREATE_PO'), 'ORDERED');
  assert.throws(() => d.transition('DRAFT', 'APPROVE_LAST'), { code: 'INVALID_TRANSITION' });
  for (const t of d.TERMINAL) assert.deepEqual(d.allowedEvents(t), []);
});

test('AC-05/06/07 decisions: self-approval refused, order enforced, override note needed', () => {
  let steps = [
    { stepNo: 1, role: 'owner', approverId: 'omar', status: 'open' },
    { stepNo: 2, role: 'finance', approverId: 'sana', status: 'waiting' },
  ];
  assert.equal(d.canDecide({ steps, actorId: 'maya', requesterId: 'maya' }).ok, false);
  assert.equal(d.canDecide({ steps, actorId: 'sana', requesterId: 'maya' }).ok, false); // not her step yet
  assert.equal(d.canDecide({ steps, actorId: 'omar', requesterId: 'maya' }).ok, true);
  assert.throws(() => d.applyDecision(steps, 'approve', { comment: '', overBudget: true }), { code: 'VALIDATION' });
  const r1 = d.applyDecision(steps, 'approve', { comment: 'ok', overBudget: true });
  assert.equal(r1.event, 'APPROVE_STEP');
  assert.equal(r1.steps[1].status, 'open');
  const r2 = d.applyDecision(r1.steps, 'approve', { comment: 'Q1 equipment reserve', overBudget: true });
  assert.equal(r2.event, 'APPROVE_LAST');
  assert.throws(() => d.applyDecision(steps, 'reject', { comment: '  ' }), { code: 'VALIDATION' });
});

test('one person cannot approve two steps unless the admin allows it (FR-14)', () => {
  const steps = [
    { stepNo: 1, role: 'owner', approverId: 'omar', status: 'approved' },
    { stepNo: 2, role: 'finance', approverId: 'omar', status: 'open' },
  ];
  assert.equal(d.canDecide({ steps, actorId: 'omar', requesterId: 'maya' }).ok, false);
  assert.equal(d.canDecide({ steps, actorId: 'omar', requesterId: 'maya', allowSamePersonTwice: true }).ok, true);
});

test('AC-08 material edit resets steps and supersedes old decisions', () => {
  assert.equal(d.isMaterialEdit({ quantity: 5 }, { quantity: 6 }), true);
  assert.equal(d.isMaterialEdit({ quantity: 5, title: 'a' }, { quantity: 5, title: 'b' }), false);
  const steps = [
    { stepNo: 1, role: 'owner', approverId: 'omar', status: 'approved' },
    { stepNo: 2, role: 'finance', approverId: 'sana', status: 'open' },
  ];
  const fresh = d.resetSteps(steps, [{ stepNo: 1, role: 'owner', approverId: 'omar' }, { stepNo: 2, role: 'finance', approverId: 'sana' }]);
  assert.equal(fresh.superseded[0].status, 'superseded');
  assert.deepEqual(fresh.steps.map((s) => s.status), ['open', 'waiting']);
});

test('AC-02 quote comparison: B cheapest but late, recommend A, premium 5.9 percent', () => {
  const quotes = [
    { id: 1, vendor: 'Vendor A', totalMinor: 625_000, deliveryDays: 14, terms: 'Net 30', validUntil: d.addDays(TODAY, 30) },
    { id: 2, vendor: 'Vendor B', totalMinor: 590_000, deliveryDays: 21, terms: 'Net 30', validUntil: d.addDays(TODAY, 30) },
    { id: 3, vendor: 'Vendor C', totalMinor: 655_000, deliveryDays: 7, terms: 'Net 30', validUntil: d.addDays(TODAY, 30) },
  ];
  const r = d.compareQuotes(quotes, { needBy: NEED_BY, today: TODAY });
  assert.deepEqual(r.rows.map((x) => x.vendor), ['Vendor B', 'Vendor A', 'Vendor C']);
  assert.equal(r.rows[0].late, true);
  assert.equal(r.recommended.vendor, 'Vendor A');
  assert.equal(r.cheaper.vendor, 'Vendor B');
  assert.equal(r.premiumPct, 5.9);
  assert.equal(r.premiumWithinLimit, true);
  const text = d.templateRationale(r, (m) => d.formatMoney(m));
  assert.match(text, /Vendor B is cheapest at \$5,900\.00/);
});

test('LLM rationale is rejected when it invents numbers or runs long', () => {
  const input = { rows: [{ totalMinor: 590000, deliveryDays: 21 }] };
  assert.equal(d.isRationaleValid('Vendor B costs $5,900.00 and takes 21 days.', input), true);
  assert.equal(d.isRationaleValid('Vendor B costs $5,000 and takes 21 days.', input), false);
  assert.equal(d.isRationaleValid('word '.repeat(121), input), false);
});

test('AC-10 three-way match: passes, then flags variance', () => {
  const lines = [{ lineId: 1, orderedQty: 5, receivedQty: 5, unitPriceMinor: 125_000 }];
  const ok = d.threeWayMatch({ approvedTotalMinor: 625_000, poTotalMinor: 625_000, lines });
  assert.equal(ok.passed, true);
  assert.equal(ok.receivedValueMinor, 625_000);
  const bad = d.threeWayMatch({ approvedTotalMinor: 625_000, poTotalMinor: 650_000, lines: [{ ...lines[0], receivedQty: 4 }] });
  assert.equal(bad.passed, false);
  assert.equal(bad.variance.matchVariance, true);
  // 2 percent tolerance on PO vs approved: 625,000 * 2% = 12,500
  assert.equal(d.threeWayMatch({ approvedTotalMinor: 625_000, poTotalMinor: 637_500, lines }).checks[0].passed, true);
  assert.equal(d.threeWayMatch({ approvedTotalMinor: 625_000, poTotalMinor: 637_501, lines }).checks[0].passed, false);
});

test('receipt validation rejects over-receipt', () => {
  assert.equal(d.validateReceipt({ orderedQty: 5, alreadyReceivedQty: 3, newQty: 2 }).ok, true);
  assert.equal(d.validateReceipt({ orderedQty: 5, alreadyReceivedQty: 3, newQty: 3 }).code, 'VALIDATION');
});

test('input validation names the field', () => {
  assert.throws(() => d.validateQuantity(0), /quantity/);
  assert.throws(() => d.validateDate('needBy', '12/01/2026'), /needBy/);
  assert.equal(d.validateUnitPrice(1250), 125000);
  assert.throws(() => d.validateString('title', 'x'.repeat(121), { max: d.LIMITS.title }), /title/);
});

// ---- Regression tests from the Opus review of the domain layer ----
test('review: unknown decision strings are rejected, not treated as approval', () => {
  const steps = [{ stepNo: 1, role: 'owner', approverId: 'omar', status: 'open' }];
  assert.throws(() => d.applyDecision(steps, 'Reject', { comment: 'no' }), { code: 'VALIDATION' });
  assert.throws(() => d.applyDecision(steps, 'approve', { comment: null, overBudget: true }), { code: 'VALIDATION' });
  assert.throws(() => d.applyDecision([], 'approve', {}), { code: 'FORBIDDEN' });
  assert.throws(() => d.applyDecision(steps, 'reject', { comment: 'x'.repeat(1001) }), { code: 'VALIDATION' });
  // 'changes' sends the request back; RESUBMIT starts it again.
  const r = d.applyDecision(steps, 'changes', { comment: 'fix the price' });
  assert.equal(d.transition('PENDING_APPROVAL', r.event), 'CHANGES_REQUESTED');
  assert.equal(d.transition('CHANGES_REQUESTED', 'RESUBMIT'), 'PENDING_APPROVAL');
});

test('review: RECEIVED requests still count as spent', () => {
  assert.deepEqual(d.sumRequests([{ requestNo: 'X', status: 'RECEIVED', totalMinor: 1000 }]), { spentMinor: 1000, committedMinor: 0 });
});

test('review: requester-owner escalates upward, one person never holds two steps', () => {
  const approvers = { owner: 'omar', finance: 'sana' };
  assert.deepEqual(d.resolveApprovalChain(['owner'], approvers, 'omar').chain.map((c) => c.approverId), ['sana']);
  const same = d.resolveApprovalChain(['owner', 'finance'], { owner: 'omar', finance: 'omar' }, 'maya');
  assert.deepEqual(same.chain.map((c) => [c.role, c.approverId]), [['finance', 'omar']]);
  const kept = d.resolveApprovalChain(['owner', 'finance'], { owner: 'omar', finance: 'omar' }, 'maya', { allowSamePersonTwice: true });
  assert.equal(kept.chain.length, 2);
});

test('review: bad totals and mixed categories', () => {
  assert.equal(d.evaluatePolicy({ totalMinor: 0, overBudget: false, today: TODAY }).violations[0].rule, 'R-TOTAL');
  assert.equal(d.evaluatePolicy({ totalMinor: NaN, overBudget: false, today: TODAY }).violations[0].rule, 'R-TOTAL');
  const p = d.evaluatePolicy({ totalMinor: 1000, overBudget: false, categories: ['Hardware', 'saas'], today: TODAY });
  assert.deepEqual(p.steps, ['owner', 'security']);
  // A partial admin policy is merged with the defaults instead of crashing.
  assert.deepEqual(d.evaluatePolicy({ totalMinor: 100, overBudget: false, today: TODAY }, { financeAboveMinor: 50 }).steps, ['owner', 'finance']);
});

test('review: policy boundaries (> not >=) and need-by edges', () => {
  const at = (totalMinor) => d.evaluatePolicy({ totalMinor, overBudget: false, quoteCount: 0, today: TODAY });
  assert.equal(at(200_000).quotesRequired, 0);
  assert.equal(at(200_001).quotesRequired, 2);
  assert.equal(at(1_000_001).quotesRequired, 3);
  assert.deepEqual(at(500_000).steps, ['owner']);
  assert.deepEqual(at(500_001).steps, ['owner', 'finance']);
  const nb = (days) => d.evaluatePolicy({ totalMinor: 100, overBudget: false, needBy: d.addDays(TODAY, days), today: TODAY });
  assert.equal(nb(0).warnings.length, 1);
  assert.equal(nb(6).warnings.length, 1);
  assert.equal(nb(7).warnings.length, 0);
  assert.equal(nb(-1).violations.length, 1);
});

test('review: money text parsing and half-cent rounding', () => {
  assert.equal(d.toMinor(10.075), 1008);
  assert.equal(d.toMinor(8.575), 858);
  assert.equal(d.toMinor(1.005), 101);
  assert.equal(d.toMinor('12'), 1200);
  assert.throws(() => d.toMinor(''));
  assert.throws(() => d.toMinor('0x10'));
});

test('review: impossible calendar dates are rejected', () => {
  assert.throws(() => d.validateDate('needBy', '2026-02-30'));
  assert.throws(() => d.periodFor('garbage'));
  assert.equal(d.validateDate('needBy', '2028-02-29'), '2028-02-29'); // leap day is real
});

test('review: extra state-machine paths and prototype keys', () => {
  assert.equal(d.transition('CHANGES_REQUESTED', 'WITHDRAW'), 'CANCELLED');
  assert.equal(d.transition('PARTIALLY_RECEIVED', 'WORK_ITEM_REMOVED'), 'CANCELLED');
  assert.throws(() => d.transition('DRAFT', 'constructor'), { code: 'INVALID_TRANSITION' });
  assert.equal(d.canTransition('RECEIVED', 'CLOSE'), true);
  assert.equal(d.canTransition('APPROVED', 'CANCEL_AFTER_APPROVAL'), true);
});

test('review: material edits see line changes', () => {
  const a = { costCenterId: 1, lines: [{ id: 1, quantity: 5, unitPriceMinor: 100, vendor: 'x' }] };
  assert.equal(d.isMaterialEdit(a, { ...a, lines: [...a.lines, { id: 2, quantity: 1, unitPriceMinor: 1, vendor: 'x' }] }), true);
  assert.equal(d.isMaterialEdit(a, { ...a, lines: [{ ...a.lines[0], unitPriceMinor: 101 }] }), true);
  assert.equal(d.isMaterialEdit(a, { ...a }), false);
});

test('review: receipt validation needs real integers', () => {
  assert.equal(d.validateReceipt({ orderedQty: 5, newQty: 10 }).ok, false);
});

test('review: premium limit is exact and premium amount is exposed', () => {
  const mk = (b) => d.compareQuotes([
    { id: 1, vendor: 'Late', totalMinor: 100000, deliveryDays: 30, terms: 't' },
    { id: 2, vendor: 'OnTime', totalMinor: b, deliveryDays: 5, terms: 't' },
  ], { needBy: NEED_BY, today: TODAY });
  assert.equal(mk(110000).premiumWithinLimit, true);
  assert.equal(mk(110040).premiumWithinLimit, false);
  assert.equal(mk(110040).premiumMinor, 10040);
  assert.match(d.templateRationale(mk(150000), (m) => String(m)), /above the 10 percent guide/);
  const allLate = d.compareQuotes([{ id: 1, vendor: 'A', totalMinor: 1, deliveryDays: 99, terms: 't' }], { needBy: NEED_BY, today: TODAY });
  assert.match(d.templateRationale(allLate, String), /misses the need-by/);
  assert.throws(() => d.compareQuotes([], { needBy: '', today: TODAY }), { code: 'VALIDATION' });
});

test('review: string validation trims first and has a default limit', () => {
  assert.throws(() => d.validateString('title', '   ', { max: 120 }), /required/);
  assert.throws(() => d.validateString('t', 'x'.repeat(5000)));
  assert.throws(() => d.validateLineCount(51));
  assert.equal(d.validateLineCount(50), 50);
  assert.throws(() => d.validateRawText('x'.repeat(20001)));
});

test('review: same person in NON-adjacent steps keeps only the higher step', () => {
  const approvers = { owner: 'A', security: 'B', finance: 'A' };
  const r = d.resolveApprovalChain(['owner', 'security', 'finance'], approvers, 'maya');
  assert.deepEqual(r.chain.map((c) => [c.stepNo, c.role, c.approverId]), [[1, 'security', 'B'], [2, 'finance', 'A']]);
  const kept = d.resolveApprovalChain(['owner', 'security', 'finance'], approvers, 'maya', { allowSamePersonTwice: true });
  assert.deepEqual(kept.chain.map((c) => c.role), ['owner', 'security', 'finance']);
});

test('review: rationale numbers come only from numeric fields, any common format', () => {
  const input = {
    requestNo: 'BD-0007',
    needBy: '2026-12-30',
    ranked: [
      { rank: 1, vendor: 'Vendor 3', total: 6250, deliveryDays: 21, warnings: ['Vendor 3 delivers in 21 days, 99 too late.'], terms: 'Net 45' },
      { rank: 2, vendor: 'Acme', total: 6500.5, deliveryDays: 5 },
    ],
    premium: 250.5,
    premiumPct: 4,
  };
  for (const ok of ['Vendor 3 costs 6,250.00.', 'Vendor 3 costs $6,250.', 'Vendor 3 costs 6250 in 21 days.',
    'Acme is $250.50 (4%) more at 6,500.50.', 'BD-0007 is needed by 2026-12-30.']) {
    assert.equal(d.isRationaleValid(ok, input), true, ok);
  }
  // Numbers that only appear inside strings (warning text, terms) are not allowed.
  assert.equal(d.isRationaleValid('It is 99 days late.', input), false);
  assert.equal(d.isRationaleValid('Pay on Net 45.', input), false);
  // Unknown request numbers, dates, URLs and badly grouped numbers are rejected.
  assert.equal(d.isRationaleValid('See BD-0008.', input), false);
  assert.equal(d.isRationaleValid('Needed by 2026-12-31.', input), false);
  assert.equal(d.isRationaleValid('Details at https://example.com', input), false);
  assert.equal(d.isRationaleValid('Costs 62,50.', input), false);
});

test('rationale may state correct differences and written-out dates, not invented ones', () => {
  const result = d.compareQuotes([
    { vendor: 'Vendor A', totalMinor: 60_000, deliveryDays: 5 },
    { vendor: 'Vendor B', totalMinor: 54_000, deliveryDays: 14 },
  ], { needBy: '2027-01-20', today: '2026-12-22' });
  const comparedWithRecommended = d.differencesFromRecommended(result);
  assert.deepEqual(comparedWithRecommended, [{
    vendor: 'Vendor A', price: 'higher', priceDifferenceMinor: 6000, differencePctOfRecommended: 11.1, differencePctOfThisQuote: 10,
    delivery: 'faster', deliveryDaysDifference: 9,
  }]);
  const input = { needBy: '2027-01-20', comparedWithRecommended };
  for (const ok of ['Vendor B is $60 cheaper than Vendor A.', 'Vendor B saves 10%.', 'Vendor A costs 11% more.', 'Vendor A is 9 days faster.',
    'Both arrive before January 20, 2027.', 'Both arrive before 20 Jan 2027.', 'Needed by January 20th.']) {
    assert.equal(d.rationaleProblem(ok, input), null, ok);
  }
  for (const bad of ['Vendor B is $65 cheaper.', 'Vendor B saves 12%.', 'Before January 21, 2027.', 'Before January 20, 2028.', 'Before 120 January.']) {
    assert.match(d.rationaleProblem(bad, input), /^number /, bad);
  }
});
