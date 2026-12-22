// Golden journey of spec section 3 end to end through the service layer:
// acceptance criteria AC-01 to AC-10 and AC-14 (spec 12.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAYA, OMAR, PRIYA, SANA, NEED_BY, addJourneyQuotes, as, auditRows, data, demoInstall, mayaDraft } from './helpers.js';

async function designBudget(services) {
  const b = data(await services.getBudgetStatus(as(SANA), { costCenter: 'Design' }));
  return { spent: b.spent, committed: b.committed, remaining: b.remaining };
}

test('golden journey: Maya drafts, Omar and Sana approve, Priya orders, Sana receives', async () => {
  const { services, jira, llm, db } = await demoInstall();

  // AC-01: draft with budget impact and policy outcome.
  const draft = await mayaDraft(services);
  assert.equal(draft.requestNo, 'BD-0016');
  assert.equal(draft.total, 6250);
  assert.equal(draft.currency, 'USD');
  assert.equal(draft.budgetImpact.remaining, 4500);
  assert.equal(draft.budgetImpact.overBudget, true);
  assert.equal(draft.budgetImpact.amountOver, 1750);
  assert.deepEqual(draft.policy.approvalSteps.map((s) => [s.role, s.approverAccountId]), [['owner', OMAR], ['finance', SANA]]);
  assert.equal(draft.policy.quotesRequired, 2);
  assert.equal(draft.policy.overrideNoteRequired, true);
  const issue = jira.issues.get(draft.issueKey);
  assert.equal(issue.summary, '[BD-0016] Laptops for the design team');
  assert.ok(issue.labels.has('buydesk') && issue.labels.has('bd-draft'));

  // AC-03: fewer than two quotes -> submit fails with the R5 message, stays DRAFT.
  const early = await services.submitRequest(as(MAYA, 'rovo'), { requestNo: 'BD-0016', confirm: true });
  assert.equal(early.error.code, 'VALIDATION');
  assert.match(early.error.message, /needs 2 quotes; 0 attached/);
  assert.equal(data(await services.getRequestStatus(as(MAYA), { requestNo: 'BD-0016' })).request.state, 'DRAFT');

  // AC-02: three quotes; B is cheapest but late, A is recommended and both are named.
  const quotes = await addJourneyQuotes(services, 'BD-0016');
  llm.text = 'Vendor B is cheapest at 5,900 but needs 21 days; Vendor A costs 6,250 and arrives in 14 days, 5.9 percent more.';
  const cmp = data(await services.compareQuotes(as(MAYA, 'rovo'), { requestNo: 'BD-0016' }));
  assert.deepEqual(cmp.ranked.map((r) => [r.vendor, r.total]), [['Vendor B', 5900], ['Vendor A', 6250], ['Vendor C', 6550]]);
  assert.ok(cmp.ranked[0].warnings.some((w) => w.type === 'DELIVERY'));
  assert.equal(cmp.recommended.vendor, 'Vendor A');
  assert.equal(cmp.cheaper.vendor, 'Vendor B');
  assert.equal(cmp.premiumPct, 5.9);
  assert.equal(cmp.rationaleSource, 'llm');
  // Correct differences are facts too: C costs 300 more than the recommended A and is 7 days faster.
  llm.text = 'Vendor C costs 300 more than Vendor A (4.8 percent) but arrives 7 days sooner.';
  assert.equal(data(await services.compareQuotes(as(MAYA, 'rovo'), { requestNo: 'BD-0016' })).rationaleSource, 'llm');
  // A rationale with an invented number is rejected and replaced by the template.
  llm.text = 'Vendor A is best, saving 9,999.';
  const fallback = data(await services.compareQuotes(as(MAYA, 'rovo'), { requestNo: 'BD-0016' }));
  assert.equal(fallback.rationaleSource, 'template');
  assert.equal(fallback.note, 'explanation unavailable');
  assert.match(fallback.rationale, /Vendor A/);

  // AC-04: confirm pattern, then PENDING_APPROVAL with Omar's step open and the label set.
  const unconfirmed = await services.submitRequest(as(MAYA, 'rovo'), { requestNo: 'BD-0016', selectedQuoteId: quotes['Vendor A'] });
  assert.equal(unconfirmed.error.code, 'CONFIRMATION_REQUIRED');
  assert.match(unconfirmed.error.message, /\$6,250\.00 with Vendor A/);
  const submitted = data(await services.submitRequest(as(MAYA, 'rovo'), { requestNo: 'BD-0016', selectedQuoteId: quotes['Vendor A'], confirm: true }));
  assert.equal(submitted.status, 'PENDING_APPROVAL');
  assert.deepEqual(submitted.firstApprover, { accountId: OMAR, role: 'owner' });
  assert.ok(issue.labels.has('bd-pending-approval') && !issue.labels.has('bd-draft'));
  assert.equal(issue.comments.at(-1).mention, OMAR);
  assert.ok(auditRows(db).some((e) => e.event_type === 'SUBMITTED' && e.source === 'rovo' && e.request_no === 'BD-0016'));
  // AC-14: the pending request is now committed.
  assert.deepEqual(await designBudget(services), { spent: 11200, committed: 10550, remaining: -1750 });

  // AC-05: Maya cannot approve her own request; the attempt is audited, nothing changes.
  const self = await services.decideRequest(as(MAYA, 'rovo'), { requestNo: 'BD-0016', decision: 'approve', comment: 'ok', confirm: true });
  assert.equal(self.error.code, 'FORBIDDEN');
  assert.ok(auditRows(db).some((e) => e.event_type === 'REFUSED' && e.request_no === 'BD-0016' && e.actor_account_id === MAYA));

  // AC-06: Omar sees it waiting and approves; Sana's Finance step opens.
  const queue = data(await services.listMyApprovals(as(OMAR, 'rovo'), {}));
  assert.deepEqual(queue.approvals.map((a) => [a.requestNo, a.overBudget]), [['BD-0016', true]]);
  const noNote = await services.decideRequest(as(OMAR, 'rovo'), { requestNo: 'BD-0016', decision: 'approve', confirm: true });
  assert.equal(noNote.error.code, 'VALIDATION'); // over budget: an approval needs a comment
  const omar = data(await services.decideRequest(as(OMAR, 'rovo'), { requestNo: 'BD-0016', decision: 'approve', comment: 'Needed for the new hires.', confirm: true }));
  assert.deepEqual(omar.nextApprover, { accountId: SANA, role: 'finance' });
  let view = data(await services.getRequestStatus(as(MAYA), { requestNo: 'BD-0016' }));
  assert.deepEqual(view.approvals.map((a) => [a.role, a.status, a.comment]), [['owner', 'done', 'Needed for the new hires.'], ['finance', 'open', '']]);
  assert.ok(view.approvals[0].decidedAt);

  // AC-07: Sana must write the override note.
  const bare = await services.decideRequest(as(SANA, 'panel'), { requestNo: 'BD-0016', decision: 'approve', comment: '', confirm: true });
  assert.equal(bare.error.code, 'VALIDATION');
  const sana = data(await services.decideRequest(as(SANA, 'panel'), { requestNo: 'BD-0016', decision: 'approve', comment: 'Q1 equipment reserve', confirm: true }));
  assert.equal(sana.status, 'APPROVED');
  assert.ok(issue.labels.has('bd-approved'));

  // Segregation of duties: Sana approved it, so she cannot create the PO.
  assert.equal((await services.createPurchaseOrder(as(SANA), { requestNo: 'BD-0016', confirm: true })).error.code, 'FORBIDDEN');

  // AC-09: Priya creates the PO; committed is unchanged.
  const before = await designBudget(services);
  const po = data(await services.createPurchaseOrder(as(PRIYA, 'rovo'), { requestNo: 'BD-0016', confirm: true }));
  assert.equal(po.status, 'ORDERED');
  assert.equal(po.poNo, 'PO-0011');
  assert.equal(po.vendor, 'Vendor A');
  assert.deepEqual(await designBudget(services), before);

  // Segregation of duties: Priya created the PO, so she cannot record the receipt.
  assert.equal((await services.recordReceipt(as(PRIYA), { requestNo: 'BD-0016', lineNo: 1, quantity: 5 })).error.code, 'FORBIDDEN');

  // AC-10: Sana receives 3 then 2; match passes; spent grows by the received value.
  const partial = data(await services.recordReceipt(as(SANA), { requestNo: 'BD-0016', lineNo: 1, quantity: 3 }));
  assert.equal(partial.status, 'PARTIALLY_RECEIVED');
  assert.deepEqual(await designBudget(services), { spent: 14950, committed: 6800, remaining: -1750 });
  const over = await services.recordReceipt(as(SANA), { requestNo: 'BD-0016', lineNo: 1, quantity: 3 });
  assert.equal(over.error.code, 'VALIDATION'); // over-receipt
  const done = data(await services.recordReceipt(as(SANA), { requestNo: 'BD-0016', lineNo: 1, quantity: 2 }));
  assert.equal(done.status, 'CLOSED');
  assert.equal(done.match.passed, true);
  assert.ok(auditRows(db).some((e) => e.event_type === 'REQUEST_CLOSED' && e.request_no === 'BD-0016'));

  // AC-14: the dashboard moved 6,250 from committed to spent.
  const dash = data(await services.getDashboard(as(SANA), {}));
  const design = dash.costCenters.find((c) => c.code === 'DESIGN');
  assert.deepEqual([design.spent, design.committed, design.remaining], [17450, 4300, -1750]);
  view = data(await services.getRequestStatus(as(MAYA), { requestNo: 'BD-0016' }));
  assert.equal(view.match.passed, true);
  assert.equal(view.request.lines[0].received, 5);
  assert.ok(view.activity.length > 0 && view.activity.length <= 10);
  assert.equal(view.activity[0].eventType, 'REQUEST_CLOSED'); // newest first
  assert.ok(issue.labels.has('bd-closed'));
  assert.equal(view.request.needBy, NEED_BY);
});

test('AC-08: a material edit while pending resets approvals and supersedes old decisions', async () => {
  const { services, jira } = await demoInstall();
  const draft = await mayaDraft(services);
  const quotes = await addJourneyQuotes(services, draft.requestNo);
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, selectedQuoteId: quotes['Vendor A'], confirm: true }));
  data(await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'approve', comment: 'ok', confirm: true }));
  const { request } = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));

  // A stale version is refused with CONFLICT.
  const stale = await services.updateRequest(as(MAYA), { requestNo: draft.requestNo, expectedVersion: request.version - 1, fields: { lines: [{ lineNo: 1, quantity: 6 }] } });
  assert.equal(stale.error.code, 'CONFLICT');

  const edited = data(await services.updateRequest(as(MAYA), { requestNo: draft.requestNo, expectedVersion: request.version, fields: { lines: [{ lineNo: 1, quantity: 6 }] } }));
  assert.equal(edited.approvalsReset, true);
  assert.equal(edited.total, 7500);
  assert.deepEqual(edited.firstApprover, { accountId: OMAR, role: 'owner' });
  const view = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));
  assert.equal(view.request.state, 'PENDING_APPROVAL');
  assert.deepEqual(view.approvals.map((a) => [a.round, a.role, a.status]), [
    [1, 'owner', 'superseded'], [1, 'finance', 'skipped'], [2, 'owner', 'open'], [2, 'finance', 'pending'],
  ]);
  assert.ok(view.activity.some((a) => a.eventType === 'APPROVALS_RESET'));
  assert.match(jira.issues.get(draft.issueKey).comments.at(-1).text, /needs your approval again/);

  // While pending, even a title edit resets the chain: approvers approved what they saw (review #8).
  const titled = data(await services.updateRequest(as(MAYA), { requestNo: draft.requestNo, expectedVersion: view.request.version, fields: { title: 'Laptops (6)' } }));
  assert.equal(titled.approvalsReset, true);
});

test('request changes sends it back; the requester edits and resubmits into a new round', async () => {
  const { services } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 }); // 1,000: owner only, no quotes
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  const noComment = await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'request_changes', confirm: true });
  assert.equal(noComment.error.code, 'VALIDATION');
  const back = data(await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'request_changes', comment: 'Add a justification', confirm: true }));
  assert.equal(back.status, 'CHANGES_REQUESTED');
  const { request } = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));
  data(await services.updateRequest(as(MAYA), { requestNo: draft.requestNo, expectedVersion: request.version, fields: { justification: 'Replacement for a broken one' } }));
  const again = data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  assert.equal(again.status, 'PENDING_APPROVAL');
  const approved = data(await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'approve', confirm: true }));
  assert.equal(approved.status, 'APPROVED'); // within budget: no comment needed
  const rejectLater = await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'reject', comment: 'x', confirm: true });
  assert.equal(rejectLater.error.code, 'INVALID_TRANSITION');
});
