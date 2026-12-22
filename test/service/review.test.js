// Tests for the review fixes (numbers refer to the review list): identity,
// crash safety, Jira outbox idempotency, Finance scoping, segregation of
// duties, edits while pending, rate limiting, budget privacy, per-period
// budgets, idempotent lines, retention, reassignment, audit robustness,
// CSV paging, display names and cost center removal. All of it runs on the
// MySQL-like test database (changed-rows affectedRows, strict DATETIME).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERIN, MAYA, NEED_BY, OMAR, PRIYA, SANA, STRANGER, accountId, addJourneyQuotes, as, auditRows, data, demoInstall,
  fakeJira, fakeLlm, freshInstall, mayaDraft,
} from './helpers.js';
import { createServices } from '../../src/service/index.ts';
import { isAccountId, validateCtx } from '../../src/service/call.ts';
import { createSqliteDb } from '../../src/db/sqliteDb.ts';

const FIONA = accountId(8); // finance account of the ENG cost center only
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Make the next db.exec whose SQL matches `pattern` throw (simulates a crash at that point). */
function crashOnce(db, pattern) {
  const original = db.exec;
  db.exec = async (sql, params) => {
    if (pattern.test(sql)) {
      db.exec = original;
      throw new Error('simulated crash');
    }
    return original(sql, params);
  };
}

/** Rows straight from SQL. */
const rows = (db, sql, ...params) => db.raw.prepare(sql).all(...params);
const requestRow = (db, no) => rows(db, 'SELECT * FROM requests WHERE request_no = ?', no)[0];

/** Maya's 6,250 laptops request submitted with quote A: owner (Omar) then Finance (Sana). */
async function pendingLaptops(services) {
  const draft = await mayaDraft(services);
  const quotes = await addJourneyQuotes(services, draft.requestNo);
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, selectedQuoteId: quotes['Vendor A'], confirm: true }));
  return draft.requestNo;
}

// ---------------------------------------------------------------------------
// 1. identity
// ---------------------------------------------------------------------------

test('#1 the system identity can never come from outside; ids must look like Atlassian account ids', async () => {
  const { services } = await demoInstall();
  assert.equal(isAccountId('5b10a2844c20165700ede21f'), true);
  assert.equal(isAccountId('557058:f58131cb-b67d-43c7-b30d-6b58d40bd077'), true);
  assert.equal(isAccountId('qm:a1b2c3d4-0000-4000-8000-000000000001:a1b2c3d4-0000-4000-8000-000000000002'), true);
  for (const bad of ['system', 'SYSTEM', 'admin', '', 'acc-maya', '712020:not-a-uuid']) assert.equal(isAccountId(bad), false, bad);
  assert.throws(() => validateCtx({ accountId: 'system', source: 'panel' }), /Could not tell who is calling/);
  assert.throws(() => validateCtx({ accountId: MAYA, source: 'system' }), /source/);
  // 'system' from outside: refused everywhere, including the job methods and reads.
  for (const [method, input] of [
    ['getRequestStatus', { requestNo: 'BD-0012' }], ['listRequests', {}], ['exportAuditCsv', {}],
    ['decideRequest', { requestNo: 'BD-0012', decision: 'approve', comment: 'x', confirm: true }],
    ['sendApprovalReminders', {}], ['repairJiraSync', {}],
  ]) {
    const res = await services[method]({ accountId: 'system', source: 'system' }, input);
    assert.equal(res.ok, false, method);
    assert.ok(['FORBIDDEN', 'VALIDATION'].includes(res.error.code), method);
  }
  // The scheduled jobs (called WITHOUT a ctx) still run as the system.
  assert.equal(data(await services.repairJiraSync()).failed, 0);
  // A job method called WITH a person's ctx runs as that person (not privileged).
  assert.ok(data(await services.sendApprovalReminders(as(STRANGER), {})));
});

// ---------------------------------------------------------------------------
// 3. upserts on MySQL semantics
// ---------------------------------------------------------------------------

test('#3 re-saving identical settings and budgets works on MySQL semantics', async () => {
  const { services } = freshInstall();
  const payload = { costCenters: [{ code: 'OPS', name: 'Operations', ownerAccountId: OMAR, groups: ['ops'], budget: 1000 }] };
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload }));
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload })); // same data, same instant
  data(await services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'BUY', workType: 'Task' } }));
  data(await services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'BUY', workType: 'Task' } }));
});

// ---------------------------------------------------------------------------
// 4. crash safety
// ---------------------------------------------------------------------------

test('#4 draftRequest: concurrent retries with one clientRequestId create one request with its line', async () => {
  const { services, db } = await demoInstall();
  const input = { title: 'Laptops', description: '5 laptops', quantity: 5, unitPrice: 1250, needBy: NEED_BY, clientRequestId: 'race-1' };
  const [a, b] = await Promise.all([services.draftRequest(as(MAYA, 'mcp'), input), services.draftRequest(as(MAYA, 'mcp'), input)]);
  assert.equal(data(a).requestNo, data(b).requestNo);
  assert.equal(data(a).total, 6250);
  assert.equal(data(b).total, 6250); // never a half-written request with total 0
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM requests WHERE client_request_id = 'race-1'")[0].n, 1);
  const id = requestRow(db, data(a).requestNo).id;
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM request_lines WHERE request_id = ?', id)[0].n, 1);
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM request_lines WHERE request_id NOT IN (SELECT id FROM requests)')[0].n, 0);
});

test('#4 submitRequest: a crash before the status flip leaves a DRAFT nobody is asked to approve', async () => {
  const { services, db } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  crashOnce(db, /^UPDATE requests SET status/);
  await assert.rejects(() => services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }), /simulated crash/);
  assert.equal(requestRow(db, draft.requestNo).status, 'DRAFT');
  assert.ok(!data(await services.listMyApprovals(as(OMAR), {})).approvals.some((a) => a.requestNo === draft.requestNo));
  const view = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));
  assert.equal(view.viewer.isOpenStepApprover, false);
  // The retry works and supersedes the unused round.
  const ok = data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  assert.equal(ok.status, 'PENDING_APPROVAL');
  const live = rows(db, "SELECT * FROM approval_steps WHERE request_id = ? AND status = 'open'", requestRow(db, draft.requestNo).id);
  assert.equal(live.length, 1);
  assert.equal(live[0].round_no, 2);
});

test('#4 decideRequest: decision recorded on the step first; the repair job finishes the move', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await pendingLaptops(services);
  data(await services.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'ok', confirm: true }));
  crashOnce(db, /^UPDATE requests SET status/);
  await assert.rejects(() => services.decideRequest(as(SANA), { requestNo: no, decision: 'approve', comment: 'Override: needed now', confirm: true }), /simulated crash/);
  assert.equal(requestRow(db, no).status, 'PENDING_APPROVAL'); // step says approved, request lags behind
  // A second click cannot decide again: the step is no longer open.
  assert.equal((await services.decideRequest(as(SANA), { requestNo: no, decision: 'approve', comment: 'again', confirm: true })).error.code, 'FORBIDDEN');
  data(await services.repairJiraSync()); // inside the grace period: not touched yet
  assert.equal(requestRow(db, no).status, 'PENDING_APPROVAL');
  clock.advance(11 * MIN);
  const repaired = data(await services.repairJiraSync()).repaired;
  assert.deepEqual(repaired, [{ requestNo: no, action: 'completed-decision' }]);
  const row = requestRow(db, no);
  assert.equal(row.status, 'APPROVED');
  assert.equal(row.approved_total_minor, 625000);
  assert.ok(auditRows(db).some((e) => e.event_type === 'REPAIRED' && e.actor_account_id === 'system'));
});

test('#4 repair: a pending request with an approved step and a waiting step gets its next step opened; no steps restarts the chain', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await pendingLaptops(services);
  const id = requestRow(db, no).id;
  // Simulate a crash between "record approval" and "open the next step".
  db.raw.prepare("UPDATE approval_steps SET status = 'approved', decided_by = ? WHERE request_id = ? AND step_no = 1").run(OMAR, id);
  clock.advance(11 * MIN);
  assert.deepEqual(data(await services.repairJiraSync()).repaired, [{ requestNo: no, action: 'opened-next-step' }]);
  assert.equal(data(await services.listMyApprovals(as(SANA), {})).approvals.filter((a) => a.requestNo === no).length, 1);
  // No steps at all: restart from the stored policy snapshot.
  db.raw.prepare('DELETE FROM approval_steps WHERE request_id = ?').run(id);
  clock.advance(11 * MIN);
  assert.deepEqual(data(await services.repairJiraSync()).repaired, [{ requestNo: no, action: 'restarted-chain' }]);
  assert.equal(rows(db, "SELECT role FROM approval_steps WHERE request_id = ? AND status = 'open'", id)[0].role, 'owner');
});

test('#4 createPurchaseOrder: PO row first and reused on retry; missing PO is a clear error, not a TypeError', async () => {
  const { services, db } = await demoInstall();
  const poCount = () => rows(db, 'SELECT COUNT(*) AS n FROM purchase_orders')[0].n;
  const before = poCount();
  crashOnce(db, /^UPDATE requests SET status/);
  await assert.rejects(() => services.createPurchaseOrder(as(PRIYA), { requestNo: 'BD-0015', confirm: true }), /simulated crash/);
  assert.equal(requestRow(db, 'BD-0015').status, 'APPROVED');
  assert.equal(poCount(), before + 1);
  const po1 = rows(db, 'SELECT po_no FROM purchase_orders WHERE request_id = ?', requestRow(db, 'BD-0015').id)[0].po_no;
  const ok = data(await services.createPurchaseOrder(as(PRIYA), { requestNo: 'BD-0015', confirm: true }));
  assert.equal(ok.poNo, po1); // same PO, same number
  assert.equal(poCount(), before + 1);
  assert.equal(ok.status, 'ORDERED');
  // A request that lost its PO row answers CONFLICT.
  db.raw.prepare('DELETE FROM purchase_orders WHERE request_id = ?').run(requestRow(db, 'BD-0006').id);
  const res = await services.recordReceipt(as(SANA), { requestNo: 'BD-0006', lineNo: 1, quantity: 1 });
  assert.equal(res.error.code, 'CONFLICT');
});

test('#4 recordReceipt: receipts are the source of truth; a crash after the insert is settled by the repair job', async () => {
  const { services, db, clock } = await demoInstall();
  crashOnce(db, /^UPDATE requests SET status/);
  await assert.rejects(() => services.recordReceipt(as(SANA), { requestNo: 'BD-0006', lineNo: 1, quantity: 4 }), /simulated crash/);
  assert.equal(requestRow(db, 'BD-0006').status, 'ORDERED');
  // Over-receiving is still refused, because the check reads the receipts table.
  assert.equal((await services.recordReceipt(as(SANA), { requestNo: 'BD-0006', lineNo: 1, quantity: 1 })).error.code, 'VALIDATION');
  clock.advance(11 * MIN);
  assert.deepEqual(data(await services.repairJiraSync()).repaired, [{ requestNo: 'BD-0006', action: 'settled-receipts' }]);
  const row = requestRow(db, 'BD-0006');
  assert.equal(row.status, 'CLOSED');
  assert.equal(row.received_minor, 300000);
});

// ---------------------------------------------------------------------------
// 5 and 18. Jira outbox
// ---------------------------------------------------------------------------

test('#5 a create that timed out after Jira made the item is reused on retry (no duplicate work item)', async () => {
  const { services, jira, clock } = await demoInstall();
  jira.failAfterCreate = true;
  const draft = await mayaDraft(services);
  assert.equal(draft.issueKey, null);
  const issuesBefore = jira.issues.size;
  jira.failAfterCreate = false;
  clock.advance(2 * MIN);
  assert.equal(data(await services.repairJiraSync()).succeeded, 1);
  assert.equal(jira.issues.size, issuesBefore); // found by [BD-n] and reused
  const view = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));
  assert.ok(jira.issues.get(view.request.issueKey).summary.startsWith(`[${draft.requestNo}]`));
  assert.equal(view.request.version, draft.version); // storing the key did not bump the version
});

test('#5 overlapping repair runs deliver each queued comment once (claim CAS)', async () => {
  const { services, jira, clock, db } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  jira.failing = true;
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  jira.failing = false;
  clock.advance(2 * MIN);
  const before = jira.issues.get(draft.issueKey).comments.length;
  const [a, b] = await Promise.all([services.repairJiraSync(), services.repairJiraSync()]);
  assert.equal(data(a).succeeded + data(b).succeeded, 2); // label + comment, once each
  assert.equal(jira.issues.get(draft.issueKey).comments.length, before + 1);
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM outbox WHERE status <> 'done'")[0].n, 0);
});

test('#5 work item deleted in Jira: the request is cancelled by the system and its commitment released', async () => {
  const { services, jira, db } = await demoInstall();
  const no = await pendingLaptops(services);
  const before = data(await services.getBudgetStatus(as(SANA), { costCenter: 'DESIGN' })).committed;
  jira.issues.delete(requestRow(db, no).issue_key);
  // The next Jira write (the approval comment) gets a 404 and Jira confirms the item is gone.
  data(await services.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'ok', confirm: true }));
  assert.equal(requestRow(db, no).status, 'CANCELLED');
  const event = auditRows(db).find((e) => e.event_type === 'REQUEST_CANCELLED' && e.request_no === no);
  assert.equal(event.actor_account_id, 'system');
  assert.match(event.payload, /work item removed/);
  assert.equal(data(await services.getBudgetStatus(as(SANA), { costCenter: 'DESIGN' })).committed, before - 6250);
});

test('#5 giving up on a Jira write is audited', async () => {
  const { services, jira, clock, db } = await demoInstall();
  jira.failing = true;
  await mayaDraft(services);
  for (let i = 0; i < 12; i += 1) {
    clock.advance(7 * HOUR);
    data(await services.repairJiraSync());
  }
  const gaveUp = auditRows(db).filter((e) => e.event_type === 'JIRA_SYNC_GAVE_UP');
  assert.equal(gaveUp.length, 1);
  assert.equal(gaveUp[0].actor_account_id, 'system');
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM outbox WHERE status = 'failed'")[0].n, 1);
});

test('#18 inline Jira work is bounded: groups are asked once per call, at most two writes inline', async () => {
  const { services, jira } = await demoInstall();
  jira.calls = {};
  await mayaDraft(services); // no costCenter: roles and the default cost center both need the groups
  assert.equal(jira.calls.getGroups, 1);
  assert.equal(jira.calls.createIssue, 1);
  assert.equal(jira.calls.findIssueByRequestNo, undefined); // first attempt does not search
});

// ---------------------------------------------------------------------------
// 6 and 7. Finance scoping and segregation of duties
// ---------------------------------------------------------------------------

test('#6 a cost center finance account is privileged only inside its cost center', async () => {
  const { services, db } = await demoInstall();
  db.raw.prepare("UPDATE cost_centers SET finance_account_id = ? WHERE code = 'ENG'").run(FIONA);
  // Reads: ENG yes, DESIGN no (same answer as a missing request).
  assert.ok(data(await services.getRequestStatus(as(FIONA), { requestNo: 'BD-0012' })));
  assert.equal((await services.getRequestStatus(as(FIONA), { requestNo: 'BD-0005' })).error.code, 'NOT_FOUND');
  const listed = data(await services.listRequests(as(FIONA), { filters: {} })).requests.map((r) => r.costCenter);
  assert.ok(listed.length > 0 && listed.every((c) => c === 'ENG'));
  // Budgets: own cost center only.
  assert.ok(data(await services.getBudgetStatus(as(FIONA), { costCenter: 'ENG' })));
  assert.equal((await services.getBudgetStatus(as(FIONA), { costCenter: 'DESIGN' })).error.code, 'FORBIDDEN');
  // Cancel after approval and the company-wide export.
  assert.equal(data(await services.cancelRequest(as(FIONA), { requestNo: 'BD-0011', reason: 'Project stopped' })).status, 'CANCELLED');
  assert.equal((await services.cancelRequest(as(FIONA), { requestNo: 'BD-0005', reason: 'x' })).error.code, 'NOT_FOUND');
  assert.equal((await services.exportAuditCsv(as(FIONA), {})).error.code, 'FORBIDDEN');
  const view = data(await services.getRequestStatus(as(FIONA), { requestNo: 'BD-0012' }));
  assert.equal(view.viewer.isFinance, true);
});

test('#7 the requester never orders, receives or accepts a variance on their own request; earlier-round approvers cannot order', async () => {
  const { services, db } = await demoInstall();
  const roles = JSON.parse(rows(db, "SELECT setting_value FROM settings WHERE setting_key = 'roles'")[0].setting_value);
  roles.procurementAccountIds.push(MAYA, OMAR);
  roles.financeAccountIds.push(MAYA);
  db.raw.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = 'roles'").run(JSON.stringify(roles));
  assert.match((await services.createPurchaseOrder(as(MAYA), { requestNo: 'BD-0005', confirm: true })).error.message, /You requested BD-0005/);
  assert.match((await services.recordReceipt(as(MAYA), { requestNo: 'BD-0006', lineNo: 1, quantity: 1 })).error.message, /You requested BD-0006/);
  db.raw.prepare("UPDATE request_lines SET unit_price_minor = 80000 WHERE request_id = (SELECT id FROM requests WHERE request_no = 'BD-0006')").run();
  data(await services.recordReceipt(as(SANA), { requestNo: 'BD-0006', lineNo: 1, quantity: 4 }));
  assert.match((await services.acceptVariance(as(MAYA), { requestNo: 'BD-0006', comment: 'fine' })).error.message, /You requested BD-0006/);

  // Round 1: Omar approves. Maya edits (reset), the owner step is reassigned to Erin for round 2.
  const no = await pendingLaptops(services);
  data(await services.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'ok', confirm: true }));
  const version = data(await services.getRequestStatus(as(MAYA), { requestNo: no })).request.version;
  data(await services.updateRequest(as(MAYA), { requestNo: no, expectedVersion: version, fields: { justification: 'Two leave this month' } }));
  assert.equal((await services.reassignStep(as(OMAR), { requestNo: no, approverAccountId: ERIN, reason: 'away' })).error.code, 'FORBIDDEN');
  data(await services.reassignStep(as(SANA), { requestNo: no, approverAccountId: ERIN, reason: 'Omar is on leave' }));
  data(await services.decideRequest(as(ERIN), { requestNo: no, decision: 'approve', comment: 'ok', confirm: true }));
  data(await services.decideRequest(as(SANA), { requestNo: no, decision: 'approve', comment: 'Override: agreed', confirm: true }));
  // Omar's approval was superseded, but he still approved this request once.
  const refused = await services.createPurchaseOrder(as(OMAR), { requestNo: no, confirm: true });
  assert.match(refused.error.message, /You approved/);
});

// ---------------------------------------------------------------------------
// 8. edits while pending
// ---------------------------------------------------------------------------

test('#8 any edit while pending resets approvals; a category change re-runs policy and adds a step', async () => {
  const { services, db } = await demoInstall();
  const no = await pendingLaptops(services);
  data(await services.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'ok', confirm: true }));
  let version = data(await services.getRequestStatus(as(MAYA), { requestNo: no })).request.version;
  const desc = data(await services.updateRequest(as(MAYA), { requestNo: no, expectedVersion: version, fields: { lines: [{ lineNo: 1, description: 'Something else entirely' }] } }));
  assert.equal(desc.approvalsReset, true);
  version = desc.version;
  const cat = data(await services.updateRequest(as(MAYA), { requestNo: no, expectedVersion: version, fields: { category: 'Software' } }));
  assert.equal(cat.approvalsReset, true);
  assert.deepEqual(cat.policy.approvalSteps.map((s) => s.role), ['owner', 'security', 'finance']);
  const live = rows(db, 'SELECT role, status FROM approval_steps WHERE request_id = ? AND round_no = 3 ORDER BY step_no', requestRow(db, no).id);
  assert.deepEqual(live.map((s) => [s.role, s.status]), [['owner', 'open'], ['security', 'waiting'], ['finance', 'waiting']]);
});

// ---------------------------------------------------------------------------
// 9. ports
// ---------------------------------------------------------------------------

test('#9 canBrowse, findIssueByRequestNo and getUserNames are required ports', () => {
  for (const missing of ['canBrowse', 'findIssueByRequestNo', 'getUserNames', 'issueExists']) {
    const jira = fakeJira();
    delete jira[missing];
    assert.throws(() => createServices({ db: createSqliteDb(), jira, llm: fakeLlm() }), new RegExp(`jira.${missing}`));
  }
});

// ---------------------------------------------------------------------------
// 10, 11, 16. rate limit, audit payload, audit failures
// ---------------------------------------------------------------------------

test('#10 compareQuotes is rate-limited; unexpected failures count toward the limit', async () => {
  const { services, db } = await demoInstall();
  const draft = await mayaDraft(services);
  await addJourneyQuotes(services, draft.requestNo); // 1 draft + 3 quotes = 4 writes
  for (let i = 0; i < 25; i += 1) data(await services.compareQuotes(as(MAYA), { requestNo: draft.requestNo }));
  crashOnce(db, /^INSERT INTO quotes/);
  await assert.rejects(() => services.addQuote(as(MAYA), { requestNo: draft.requestNo, vendor: 'D', totalAmount: 6000, deliveryDays: 9 }), /simulated crash/);
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE event_type = 'CALL_FAILED' AND write_call = 1")[0].n, 1);
  // 4 + 25 + 1 = 30 counted calls: the next comparison is refused.
  assert.equal((await services.compareQuotes(as(MAYA), { requestNo: draft.requestNo })).error.code, 'RATE_LIMITED');
});

test('#11 the edit audit stores cleaned, bounded values only; #16 an audit failure after the commit is not an error', async () => {
  const { services, db } = await demoInstall();
  const draft = await mayaDraft(services);
  data(await services.updateRequest(as(MAYA), {
    requestNo: draft.requestNo, expectedVersion: draft.version, fields: { title: 'New title', evil: 'x'.repeat(50_000), quantity: 4 },
  }));
  const event = auditRows(db).find((e) => e.event_type === 'REQUEST_UPDATED');
  const payload = JSON.parse(event.payload);
  assert.deepEqual(payload.fields, { title: 'New title', lineUpdates: [{ lineNo: 1, quantity: 4 }] });
  assert.ok(event.payload.length < 2000);
  // The audit insert fails after the draft is saved: the caller still gets ok.
  crashOnce(db, /^INSERT INTO audit_events/);
  const saved = data(await services.draftRequest(as(MAYA), { title: 'Mouse', description: 'Mouse', quantity: 1, unitPrice: 20, needBy: NEED_BY }));
  assert.equal(requestRow(db, saved.requestNo).status, 'DRAFT');
});

// ---------------------------------------------------------------------------
// 12 and 13. budget privacy and per-period budgets
// ---------------------------------------------------------------------------

test('#12 budget figures are only shown for the caller\'s own cost centers', async () => {
  const { services } = await demoInstall();
  assert.equal(data(await services.getBudgetStatus(as(MAYA), { costCenter: 'DESIGN' })).budget, 20000); // via Jira group
  assert.equal(data(await services.getBudgetStatus(as(OMAR), {})).costCenter.code, 'DESIGN');
  assert.equal((await services.getBudgetStatus(as(MAYA), { costCenter: 'ENG' })).error.code, 'FORBIDDEN');
  assert.equal((await services.getBudgetStatus(as(STRANGER), { costCenter: 'DESIGN' })).error.code, 'FORBIDDEN');
  const dash = data(await services.getDashboard(as(MAYA), {}));
  assert.deepEqual(dash.costCenters.map((c) => c.code), ['DESIGN']);
  const total = dash.byState.reduce((s, x) => s + x.count, 0);
  assert.equal(total, 15); // Maya requested every demo request; nobody else's appear
  const stranger = data(await services.getDashboard(as(STRANGER), {}));
  assert.deepEqual(stranger.costCenters, []);
  assert.deepEqual(stranger.byState, []);
  const policy = data(await services.checkPolicy(as(STRANGER), { costCenter: 'ENG', totalAmount: 100 }));
  assert.equal(policy.budget, null);
  assert.equal(typeof policy.overBudget, 'boolean');
});

test('#13 budgets per period: named periods, carry-forward at rollover, and no budget is not "0"', async () => {
  const { services, clock } = await demoInstall();
  const ccs = data(await services.getSettings(as(PRIYA), {})).settings.costCenters.map((c) => ({
    code: c.code, name: c.name, ownerAccountId: c.ownerAccountId, financeAccountId: c.financeAccountId, groups: c.groups,
  }));
  ccs.find((c) => c.code === 'DESIGN').budgets = [{ period: '2027-Q1', amount: 30000 }];
  ccs.push({ code: 'OPS', name: 'Operations', ownerAccountId: OMAR, groups: [] });
  // A cost center needs at least one budget; the message names it.
  assert.match((await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: ccs } })).error.message, /OPS has no budget/);
  // OPS gets a budget for a LATER quarter only, so today it has none to use or carry forward.
  ccs.at(-1).budgets = [{ period: '2027-Q2', amount: 5000 }];
  assert.match((await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [{ ...ccs[0], budgets: [{ period: '2027-01', amount: 1 }] }, ...ccs.slice(1)] } })).error.message, /quarter such as 2027-Q1/);
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: ccs } }));
  clock.advance(30 * 24 * HOUR); // 2027-01-15: a new quarter
  const design = data(await services.getBudgetStatus(as(SANA), { costCenter: 'DESIGN' }));
  assert.deepEqual([design.period, design.budget, design.remaining, design.carriedForwardFrom], ['2027-Q1', 30000, 30000, undefined]);
  const mkt = data(await services.getBudgetStatus(as(SANA), { costCenter: 'MKT' }));
  assert.deepEqual([mkt.budget, mkt.carriedForwardFrom, mkt.warning.rule], [15000, '2026-Q4', 'BUDGET_CARRIED_FORWARD']);
  const ops = data(await services.getBudgetStatus(as(SANA), { costCenter: 'OPS' }));
  assert.deepEqual([ops.hasBudget, ops.budget, ops.remaining, ops.warning.rule], [false, null, null, 'BUDGET_NOT_SET']);
  const policy = data(await services.checkPolicy(as(SANA), { costCenter: 'OPS', totalAmount: 100 }));
  assert.equal(policy.overBudget, true); // no budget is never "fine": Finance must override
  assert.ok(policy.warnings.some((w) => w.rule === 'BUDGET_NOT_SET'));
  const admin = data(await services.getSettings(as(PRIYA), {})).settings.costCenters.find((c) => c.code === 'MKT');
  assert.deepEqual([admin.budget, admin.budgetCarriedForwardFrom], [15000, '2026-Q4']);
});

// ---------------------------------------------------------------------------
// 14 and 15. idempotent lines, retention, reassignment
// ---------------------------------------------------------------------------

test('#14 addRequestLine with a clientRequestId adds the line once', async () => {
  const { services, db } = await demoInstall();
  const draft = await mayaDraft(services);
  const input = { requestNo: draft.requestNo, description: 'Bag', quantity: 5, unitPrice: 40, clientRequestId: 'line-1' };
  const first = data(await services.addRequestLine(as(MAYA, 'mcp'), input));
  const again = data(await services.addRequestLine(as(MAYA, 'mcp'), input));
  assert.equal(first.total, 6450);
  assert.equal(again.duplicate, true);
  assert.equal(again.lineNo, 2);
  assert.equal(again.total, 6450);
  const [a, b] = await Promise.all([
    services.addRequestLine(as(MAYA, 'mcp'), { ...input, clientRequestId: 'line-2' }),
    services.addRequestLine(as(MAYA, 'mcp'), { ...input, clientRequestId: 'line-2' }),
  ]);
  assert.ok(data(a) && data(b));
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM request_lines WHERE request_id = ?', requestRow(db, draft.requestNo).id)[0].n, 3);
});

test('#15 pasted quote text is purged 12 months after a request ends; steps can be reassigned with a reason', async () => {
  const { services, clock, db } = await demoInstall();
  const draft = await mayaDraft(services);
  data(await services.addQuote(as(MAYA), { requestNo: draft.requestNo, vendor: 'V', totalAmount: 6000, deliveryDays: 5, rawText: 'Quote #77 from V' }));
  data(await services.cancelRequest(as(MAYA), { requestNo: draft.requestNo }));
  clock.advance(200 * 24 * HOUR);
  assert.equal(data(await services.sendApprovalReminders()).rawTextPurged, 0);
  clock.advance(200 * 24 * HOUR);
  assert.equal(data(await services.sendApprovalReminders()).rawTextPurged, 1);
  assert.equal(rows(db, "SELECT raw_text FROM quotes WHERE vendor = 'V'")[0].raw_text, null);
  assert.ok(auditRows(db).some((e) => e.event_type === 'RAW_TEXT_PURGED'));

  // Reassignment: reason required, never to the requester, audited.
  const { services: s2, db: db2, jira } = await demoInstall();
  const no = await pendingLaptops(s2);
  assert.equal((await s2.reassignStep(as(SANA), { requestNo: no, approverAccountId: ERIN })).error.code, 'VALIDATION');
  assert.equal((await s2.reassignStep(as(SANA), { requestNo: no, approverAccountId: MAYA, reason: 'x' })).error.code, 'FORBIDDEN');
  assert.equal((await s2.reassignStep(as(SANA), { requestNo: no, approverAccountId: 'system', reason: 'x' })).error.code, 'VALIDATION');
  assert.equal((await s2.reassignStep(as(SANA, 'mcp'), { requestNo: no, approverAccountId: ERIN, reason: 'x' })).error.code, 'FORBIDDEN');
  const moved = data(await s2.reassignStep(as(SANA), { requestNo: no, approverAccountId: ERIN, reason: 'Omar left' }));
  assert.deepEqual([moved.stepNo, moved.previousApproverAccountId, moved.approverAccountId], [1, OMAR, ERIN]);
  // Omar no longer holds a step, so the request is invisible to him (same answer as a missing one).
  assert.equal((await s2.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'x', confirm: true })).error.code, 'NOT_FOUND');
  assert.ok(auditRows(db2).some((e) => e.event_type === 'STEP_REASSIGNED' && /Omar left/.test(e.payload)));
  // The panel flags an inactive approver (optional port).
  jira.inactive.add(ERIN);
  const view = data(await s2.getRequestStatus(as(SANA), { requestNo: no }));
  assert.equal(view.approvals.find((a) => a.status === 'open').approverUnavailable, true);
});

// ---------------------------------------------------------------------------
// 17. CSV paging and reminder CAS
// ---------------------------------------------------------------------------

test('#17 CSV export pages through the whole trail; overlapping reminder runs comment once', async () => {
  const { services, db, jira, clock } = await demoInstall();
  const insert = db.raw.prepare(`INSERT INTO audit_events (id, seq, occurred_at, actor_account_id, source, event_type, write_call, payload)
    VALUES (?, ?, '2026-12-16 08:00:00.000', ?, 'panel', 'BULK', 0, '{}')`);
  for (let i = 0; i < 2500; i += 1) insert.run(`bulk-${i}`, i + 1, MAYA);
  const before = rows(db, 'SELECT COUNT(*) AS n FROM audit_events')[0].n;
  // At most 2,000 rows per call: follow nextAfterSeq until truncated is false.
  const first = data(await services.exportAuditCsv(as(SANA), {}));
  assert.deepEqual([first.rows, first.truncated, first.csv.split('\r\n').length], [2000, true, 2001]);
  assert.equal(first.nextAfterSeq, 2000);
  const second = data(await services.exportAuditCsv(as(SANA), { afterSeq: first.nextAfterSeq }));
  assert.equal(second.truncated, false);
  assert.equal(first.rows + second.rows, before + 1); // + the AUDIT_EXPORTED row of the first call
  assert.ok(second.nextAfterSeq > first.nextAfterSeq);
  // Nothing after the end: still a well-formed answer with both fields.
  const empty = data(await services.exportAuditCsv(as(SANA), { afterSeq: Number.MAX_SAFE_INTEGER }));
  assert.deepEqual([empty.rows, empty.truncated, empty.nextAfterSeq], [0, false, Number.MAX_SAFE_INTEGER]);

  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  clock.advance(49 * HOUR);
  const [a, b] = await Promise.all([services.sendApprovalReminders(), services.sendApprovalReminders()]);
  assert.equal(data(a).reminded + data(b).reminded, 2); // ours and BD-0012, each once
  assert.equal(jira.issues.get(draft.issueKey).comments.filter((c) => c.text.startsWith('Reminder:')).length, 1);
});

// ---------------------------------------------------------------------------
// 19. display names, requester filter, cancel reason
// ---------------------------------------------------------------------------

test('#19 names are resolved in one batch per call; requester filter takes an account id or a name', async () => {
  const { services, jira } = await demoInstall();
  Object.assign(jira.names, { [MAYA]: 'Maya Patel', [OMAR]: 'Omar Haddad', [SANA]: 'Sana Iqbal' });
  const no = await pendingLaptops(services);
  jira.calls = {};
  const view = data(await services.getRequestStatus(as(MAYA), { requestNo: no }));
  assert.equal(jira.calls.getUserNames, 1);
  assert.equal(view.request.requester.displayName, 'Maya Patel');
  assert.equal(view.approvals.find((a) => a.role === 'owner' && a.round === 1).approverName, 'Omar Haddad');
  assert.ok(view.activity.some((a) => a.actorName === 'Maya Patel'));
  const mine = data(await services.listMyApprovals(as(OMAR), {}));
  assert.equal(mine.approvals.find((a) => a.requestNo === no).requester.displayName, 'Maya Patel');
  const byId = data(await services.listRequests(as(SANA), { filters: { requester: MAYA } })).requests;
  const byName = data(await services.listRequests(as(SANA), { filters: { requester: 'maya' } })).requests;
  assert.equal(byId.length, 16);
  assert.equal(byName.length, 16);
  assert.equal(data(await services.listRequests(as(SANA), { filters: { requester: 'nobody' } })).requests.length, 0);
  assert.equal(byId[0].requester.displayName, 'Maya Patel');
  // Cancelling an APPROVED request needs a reason.
  assert.equal((await services.cancelRequest(as(SANA), { requestNo: 'BD-0015' })).error.code, 'VALIDATION');
});

// ---------------------------------------------------------------------------
// 20. cost center removal
// ---------------------------------------------------------------------------

test('#20 saveSettings removes an unused cost center and refuses to remove one that requests use', async () => {
  const { services } = await demoInstall();
  const current = data(await services.getSettings(as(PRIYA), {})).settings.costCenters.map((c) => ({
    code: c.code, name: c.name, ownerAccountId: c.ownerAccountId, financeAccountId: c.financeAccountId, groups: c.groups,
  }));
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [...current, { code: 'TMP', name: 'Temp', ownerAccountId: OMAR, budget: 100 }] } }));
  const removed = data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: current } }));
  assert.deepEqual(removed.saved.removed, ['TMP']);
  const refused = await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: current.filter((c) => c.code !== 'DESIGN') } });
  assert.equal(refused.error.code, 'VALIDATION');
  assert.match(refused.error.message, /DESIGN cannot be removed/);
  assert.equal(data(await services.getSettings(as(PRIYA), {})).settings.costCenters.length, 3);
  assert.equal((await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [{ code: 'X', name: 'X', ownerAccountId: 'system' }] } })).error.code, 'VALIDATION');
});

test('#13 the admin page form {budget:{period, amount}} sets that period, blank period = current', async () => {
  const { services } = freshInstall();
  const cc = (budget) => ({ costCenters: [{ code: 'OPS', name: 'Operations', ownerAccountId: OMAR, financeAccountId: '', groups: [], budget }] });
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: cc({ period: '', amount: 500 }) }));
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: cc({ period: '2027-q1', amount: 700 }) }));
  const ops = data(await services.getSettings(as(PRIYA), {})).settings.costCenters[0];
  assert.deepEqual(ops.budgets, [{ period: '2026-Q4', amount: 500 }, { period: '2027-Q1', amount: 700 }]);
  assert.equal(ops.budget, 500);
  assert.equal((await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: cc({ period: 'soon', amount: 1 }) })).error.code, 'VALIDATION');
});

test('an empty cost center entry is a VALIDATION error, not a crash', async () => {
  const { services } = await demoInstall();
  const res = await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [null] } });
  assert.equal(res.error.code, 'VALIDATION');
  assert.match(res.error.message, /costCenters\[0\]\.code/);
});

test('clearing a line vendor stores "no vendor"', async () => {
  const { services } = await demoInstall();
  const { requestNo } = await mayaDraft(services, { vendor: 'Vendor A' });
  const before = data(await services.getRequestStatus(as(MAYA), { requestNo }));
  assert.equal(before.request.lines[0].vendor, 'Vendor A');
  data(await services.updateRequest(as(MAYA), { requestNo, expectedVersion: before.request.version, fields: { lines: [{ lineNo: 1, vendor: '' }] } }));
  assert.equal(data(await services.getRequestStatus(as(MAYA), { requestNo })).request.lines[0].vendor, null);
});

test('decideRequest returns the stored version when another write got in between', async () => {
  const { services, db } = await demoInstall();
  const requestNo = 'BD-0012'; // seeded PENDING_APPROVAL, waiting for Erin
  const exec = db.exec;
  // Right after the decision is recorded, someone else changes the request row.
  db.exec = async (sql, params) => {
    const result = await exec.call(db, sql, params);
    if (/^UPDATE approval_steps/.test(sql)) {
      db.exec = exec;
      db.raw.prepare('UPDATE requests SET version = version + 5 WHERE request_no = ?').run(requestNo);
    }
    return result;
  };
  const decided = data(await services.decideRequest(as(ERIN), { requestNo, decision: 'approve', confirm: true }));
  const stored = db.raw.prepare('SELECT status, version FROM requests WHERE request_no = ?').get(requestNo);
  assert.equal(decided.version, stored.version);
  assert.equal(decided.status, stored.status);
});

test('justification stays off the order line and reaches the Jira work item', async () => {
  const { services, jira } = await demoInstall();
  const { requestNo, issueKey } = await mayaDraft(services, { justification: 'Two new starters' });
  const { request } = data(await services.getRequestStatus(as(MAYA), { requestNo }));
  assert.equal(request.lines[0].description, '5 laptops');
  assert.equal(request.justification, 'Two new starters');
  assert.equal(jira.issues.get(issueKey).description, '5 laptops (Justification: Two new starters)');
});

test('the requester can withdraw a request that waits for approval or was sent back', async () => {
  const { services, jira } = await demoInstall();
  for (const sendBack of [false, true]) {
    const { requestNo, issueKey } = await mayaDraft(services, { quantity: 1, unitPrice: 100 });
    data(await services.submitRequest(as(MAYA), { requestNo, confirm: true }));
    if (sendBack) data(await services.decideRequest(as(OMAR), { requestNo, decision: 'request_changes', comment: 'Fix it', confirm: true }));
    assert.equal((await services.cancelRequest(as(OMAR), { requestNo })).error.code, 'FORBIDDEN');
    assert.equal(data(await services.cancelRequest(as(MAYA), { requestNo })).status, 'CANCELLED');
    assert.equal(jira.issues.get(issueKey).finished, 'CANCELLED', 'the Jira item is finished too');
  }
});

test('only an ended request finishes the Jira item, and an outage is retried by the job', async () => {
  const { services, jira, clock } = await demoInstall();
  const { requestNo, issueKey } = await mayaDraft(services, { quantity: 1, unitPrice: 100 });
  data(await services.submitRequest(as(MAYA), { requestNo, confirm: true }));
  assert.equal(jira.issues.get(issueKey).finished, undefined);
  jira.failing = true;
  assert.equal(data(await services.decideRequest(as(OMAR), { requestNo, decision: 'reject', comment: 'No', confirm: true })).status, 'REJECTED');
  jira.failing = false;
  clock.advance(10 * 60_000);
  await services.repairJiraSync();
  assert.equal(jira.issues.get(issueKey).finished, 'REJECTED');
});
