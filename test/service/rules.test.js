// Cross-cutting rules: NOT_CONFIGURED, MCP limits (AC-11), idempotency (AC-12),
// the authorization matrix (spec 11.1), rate limiting, Jira repair, reminders,
// CSV export and the variance path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAYA, OMAR, PRIYA, SANA, STRANGER, NEED_BY, as, auditRows, data, demoInstall, freshInstall, mayaDraft,
} from './helpers.js';
import { csvCell, toCsv } from '../../src/service/csv.js';
import { METHOD_NAMES } from '../../src/service/index.js';

test('NOT_CONFIGURED: tools refuse and write nothing until setup is complete (FR-29)', async () => {
  const { services, db } = freshInstall();
  const res = await services.draftRequest(as(MAYA, 'mcp'), { title: 'x', description: 'x', quantity: 1, unitPrice: 1, needBy: NEED_BY });
  assert.equal(res.error.code, 'NOT_CONFIGURED');
  assert.match(res.error.message, /BuyDesk settings/);
  assert.equal((await services.checkPolicy(as(MAYA), { costCenter: 'DESIGN', totalAmount: 10 })).error.code, 'NOT_CONFIGURED');
  assert.equal(auditRows(db).length, 0);
  assert.equal(data(await services.getSetupStatus(as(MAYA), {})).complete, false);
});

test('every service method returns an envelope (never throws) for a bad caller', async () => {
  const { services } = freshInstall();
  for (const name of METHOD_NAMES) {
    if (name === 'sendApprovalReminders' || name === 'repairJiraSync') continue;
    const res = await services[name]({ source: 'panel' }, {});
    assert.equal(res.error.code, 'FORBIDDEN', name);
  }
});

test('AC-11: MCP can check policy and draft with a client label, but cannot submit or decide', async () => {
  const { services } = await demoInstall();
  const mcp = as(MAYA, 'mcp', 'Claude Code');
  const policy = data(await services.checkPolicy(mcp, { costCenter: 'ENG', totalAmount: 1200, category: 'Software' }));
  assert.deepEqual(policy.steps.map((s) => s.role), ['owner', 'security']);
  assert.equal(policy.overBudget, false);
  const draft = data(await services.draftRequest(mcp, { title: 'Staging license', description: 'Annual staging license', quantity: 1, unitPrice: 1200, needBy: NEED_BY, costCenter: 'ENG', clientRequestId: 'cc-1' }));
  const view = data(await services.getRequestStatus(mcp, { requestNo: draft.requestNo }));
  assert.equal(view.request.source, 'mcp');
  assert.equal(view.request.clientLabel, 'Claude Code');
  for (const [method, input] of [
    ['submitRequest', { requestNo: draft.requestNo, confirm: true }],
    ['decideRequest', { requestNo: 'BD-0012', decision: 'approve', comment: 'x', confirm: true }],
    ['createPurchaseOrder', { requestNo: 'BD-0005', confirm: true }],
    ['recordReceipt', { requestNo: 'BD-0006', lineNo: 1, quantity: 1 }],
  ]) {
    assert.equal((await services[method](mcp, input)).error.code, 'FORBIDDEN', method);
  }
});

test('AC-12: the same clientRequestId returns the first draft with a duplicate warning', async () => {
  const { services, db } = await demoInstall();
  const first = await mayaDraft(services, { clientRequestId: 'retry-1' });
  const second = await mayaDraft(services, { clientRequestId: 'retry-1', title: 'Something else' });
  assert.equal(second.requestNo, first.requestNo);
  assert.equal(second.duplicate, true);
  assert.equal(second.warnings[0].rule, 'DUPLICATE_CLIENT_REQUEST_ID');
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM requests WHERE client_request_id = 'retry-1'").get().n, 1);
  // Someone else reusing the id gets CONFLICT, not Maya's draft.
  const other = await services.draftRequest(as(OMAR), { title: 't', description: 'd', quantity: 1, unitPrice: 1, needBy: NEED_BY, costCenter: 'DESIGN', clientRequestId: 'retry-1' });
  assert.equal(other.error.code, 'CONFLICT');
});

test('read access: requester, assigned approvers and Procurement/Finance/admin; others get NOT_FOUND', async () => {
  const { services, jira } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  const no = { requestNo: draft.requestNo };
  assert.equal((await services.getRequestStatus(as(STRANGER), no)).error.code, 'NOT_FOUND');
  assert.equal((await services.getRequestStatus(as(STRANGER), { requestNo: 'BD-9999' })).error.message,
    (await services.getRequestStatus(as(STRANGER), { requestNo: 'BD-9999' })).error.message);
  assert.equal((await services.getRequestStatus(as(OMAR), no)).error.code, 'NOT_FOUND'); // not assigned before submit
  assert.ok(data(await services.getRequestStatus(as(PRIYA), no)));
  assert.ok(data(await services.getRequestStatus(as(SANA), no)));
  data(await services.submitRequest(as(MAYA), { ...no, confirm: true }));
  const omarView = data(await services.getRequestStatus(as(OMAR), no));
  assert.equal(omarView.viewer.isOpenStepApprover, true);
  assert.equal(omarView.viewer.isRequester, false);
  // Panel by issue key; panel also honours Jira browse permission.
  const byKey = data(await services.getRequestStatus(as(MAYA), { issueKey: draft.issueKey }));
  assert.equal(byKey.request.requestNo, draft.requestNo);
  assert.equal(byKey.viewer.isRequester, true);
  assert.equal((await services.getRequestStatus(as(MAYA), { issueKey: 'BUY-999' })).error.code, 'NOT_FOUND');
  jira.browse = false;
  assert.equal((await services.getRequestStatus(as(MAYA), { issueKey: draft.issueKey })).error.code, 'NOT_FOUND');
  // Lists only show visible requests.
  const strangerList = data(await services.listRequests(as(STRANGER), { filters: {} }));
  assert.equal(strangerList.requests.length, 0);
  const mayaList = data(await services.listRequests(as(MAYA), { filters: { state: 'DRAFT' } }));
  assert.ok(mayaList.requests.every((r) => r.state === 'DRAFT'));
});

test('write access follows the authorization matrix (spec 11.1)', async () => {
  const { services } = await demoInstall();
  const draft = await mayaDraft(services);
  const no = draft.requestNo;
  // Only the requester edits and submits; Procurement may add a quote.
  assert.equal((await services.addRequestLine(as(PRIYA), { requestNo: no, description: 'Bag', quantity: 1, unitPrice: 50 })).error.code, 'FORBIDDEN');
  assert.ok(data(await services.addQuote(as(PRIYA), { requestNo: no, vendor: 'P', totalAmount: 6000, deliveryDays: 10 })).quoteId);
  assert.equal((await services.addQuote(as(STRANGER), { requestNo: no, vendor: 'P', totalAmount: 6000, deliveryDays: 10 })).error.code, 'NOT_FOUND');
  assert.equal((await services.submitRequest(as(PRIYA), { requestNo: no, confirm: true })).error.code, 'FORBIDDEN');
  // Settings and audit export.
  assert.equal((await services.saveSettings(as(SANA), { step: 'policy', payload: {} })).error.code, 'FORBIDDEN');
  assert.equal((await services.exportAuditCsv(as(MAYA), {})).error.code, 'FORBIDDEN');
  assert.ok(data(await services.exportAuditCsv(as(SANA), {})).csv.startsWith('seq,at,requestNo'));
  // PO and receipts: Procurement or Finance only; accept variance: Finance or admin.
  assert.equal((await services.createPurchaseOrder(as(MAYA), { requestNo: 'BD-0005', confirm: true })).error.code, 'FORBIDDEN');
  assert.equal((await services.createPurchaseOrder(as(OMAR), { requestNo: 'BD-0005', confirm: true })).error.code, 'FORBIDDEN');
  assert.equal((await services.recordReceipt(as(MAYA), { requestNo: 'BD-0006', lineNo: 1, quantity: 1 })).error.code, 'FORBIDDEN');
  // Draft cancel by requester; approved cancel needs Finance and a reason.
  data(await services.cancelRequest(as(MAYA), { requestNo: 'BD-0007' }));
  assert.equal((await services.cancelRequest(as(MAYA), { requestNo: 'BD-0005' })).error.code, 'FORBIDDEN');
  assert.equal((await services.cancelRequest(as(SANA), { requestNo: 'BD-0005' })).error.code, 'VALIDATION');
  const cancelled = data(await services.cancelRequest(as(SANA), { requestNo: 'BD-0005', reason: 'Vendor closed' }));
  assert.equal(cancelled.status, 'CANCELLED');
  const design = data(await services.getBudgetStatus(as(SANA), { costCenter: 'DESIGN' }));
  assert.equal(design.committed, 3000); // BD-0005 (1,300) released; only BD-0006 remains committed
});

test('confirm is only demanded by submit, decide and create PO', async () => {
  const { services } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  assert.equal((await services.submitRequest(as(MAYA), { requestNo: draft.requestNo })).error.code, 'CONFIRMATION_REQUIRED');
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  assert.equal((await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'approve' })).error.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await services.createPurchaseOrder(as(PRIYA), { requestNo: 'BD-0005' })).error.code, 'CONFIRMATION_REQUIRED');
  // A forbidden caller is refused before any confirmation prompt.
  assert.equal((await services.createPurchaseOrder(as(OMAR), { requestNo: 'BD-0005' })).error.code, 'FORBIDDEN');
});

test('rate limit: 30 write calls per account per 10 minutes', async () => {
  const { services, clock } = await demoInstall();
  for (let i = 0; i < 30; i += 1) {
    data(await services.draftRequest(as(MAYA, 'mcp'), { title: `Item ${i}`, description: 'x', quantity: 1, unitPrice: 10, needBy: NEED_BY }));
  }
  const limited = await services.draftRequest(as(MAYA, 'mcp'), { title: 'one more', description: 'x', quantity: 1, unitPrice: 10, needBy: NEED_BY });
  assert.equal(limited.error.code, 'RATE_LIMITED');
  assert.ok(data(await services.checkPolicy(as(MAYA), { costCenter: 'DESIGN', totalAmount: 10 }))); // reads still work
  assert.ok(data(await services.draftRequest(as(OMAR), { title: 'x', description: 'x', quantity: 1, unitPrice: 10, needBy: NEED_BY, costCenter: 'DESIGN' })));
  clock.advance(10 * 60_000 + 1);
  assert.ok(data(await services.draftRequest(as(MAYA, 'mcp'), { title: 'later', description: 'x', quantity: 1, unitPrice: 10, needBy: NEED_BY })));
});

test('validation errors name the field; cost center ambiguity lists valid codes', async () => {
  const { services, jira } = await demoInstall();
  const bad = await services.draftRequest(as(MAYA), { title: 'x', description: 'x', quantity: 0, unitPrice: 10, needBy: NEED_BY });
  assert.match(bad.error.message, /^quantity:/);
  const date = await services.draftRequest(as(MAYA), { title: 'x', description: 'x', quantity: 1, unitPrice: 10, needBy: '2026-02-30' });
  assert.match(date.error.message, /^needBy:/);
  jira.groups[MAYA] = ['design', 'engineering'];
  const ambiguous = await services.draftRequest(as(MAYA), { title: 'x', description: 'x', quantity: 1, unitPrice: 10, needBy: NEED_BY });
  assert.match(ambiguous.error.message, /^costCenter: .*Valid codes: DESIGN, ENG, MKT/);
  const raw = await services.addQuote(as(MAYA), { requestNo: 'BD-0007', vendor: 'V', totalAmount: 1, deliveryDays: 1, rawText: 'x'.repeat(20_001) });
  assert.match(raw.error.message, /^rawText: must be at most 20000/);
});

test('Jira outage: the draft is saved, then the repair job creates the work item', async () => {
  const { services, jira, clock, db } = await demoInstall();
  jira.failing = true;
  const draft = await mayaDraft(services);
  assert.equal(draft.issueKey, null);
  assert.equal(draft.jiraPending, true);
  jira.failing = false;
  assert.equal(data(await services.repairJiraSync()).processed, 0); // backoff: not due yet
  clock.advance(2 * 60_000);
  assert.equal(data(await services.repairJiraSync()).succeeded, 1);
  const view = data(await services.getRequestStatus(as(MAYA), { requestNo: draft.requestNo }));
  assert.ok(jira.issues.get(view.request.issueKey).summary.startsWith(`[${draft.requestNo}]`));
  assert.ok(auditRows(db).some((e) => e.event_type === 'JIRA_SYNC_REPAIRED'));
});

test('reminders: one comment per step after the configured hours, at most every 48 hours', async () => {
  const { services, jira, clock } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  // Only the seeded BD-0012 has waited long enough so far.
  assert.equal(data(await services.sendApprovalReminders()).reminded, 1);
  clock.advance(49 * 3_600_000);
  assert.equal(data(await services.sendApprovalReminders()).reminded, 2); // ours, and BD-0012 again after 48 hours
  assert.match(jira.issues.get(draft.issueKey).comments.at(-1).text, /^Reminder: /);
  assert.equal(data(await services.sendApprovalReminders()).reminded, 0);
  const dash = data(await services.getDashboard(as(SANA), {}));
  assert.ok(dash.waitingLong.some((w) => w.requestNo === draft.requestNo && w.hoursWaiting >= 49));
});

test('three-way match variance keeps RECEIVED until Finance accepts it', async () => {
  const { services, db } = await demoInstall();
  // BD-0006 is ORDERED (4 x 750). Simulate a price change after ordering.
  db.raw.prepare("UPDATE request_lines SET unit_price_minor = 80000 WHERE request_id = (SELECT id FROM requests WHERE request_no = 'BD-0006')").run();
  const res = data(await services.recordReceipt(as(SANA), { requestNo: 'BD-0006', lineNo: 1, quantity: 4 }));
  assert.equal(res.status, 'RECEIVED');
  assert.equal(res.match.passed, false);
  const dash = data(await services.getDashboard(as(SANA), {}));
  assert.deepEqual(dash.matchFlags.map((f) => f.requestNo), ['BD-0006']);
  assert.equal((await services.acceptVariance(as(OMAR), { requestNo: 'BD-0006', comment: 'ok' })).error.code, 'FORBIDDEN');
  assert.equal((await services.acceptVariance(as(SANA), { requestNo: 'BD-0006' })).error.code, 'VALIDATION');
  assert.equal(data(await services.acceptVariance(as(SANA), { requestNo: 'BD-0006', comment: 'Price rise agreed' })).status, 'CLOSED');
});

test('CSV export neutralises formulas and escapes commas, quotes and newlines', async () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@SUM'), "'@SUM");
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(null), '');
  assert.equal(toCsv(['a', 'b'], [[1, 'x']]), 'a,b\r\n1,x');
  const { services } = await demoInstall();
  const draft = await mayaDraft(services);
  data(await services.addQuote(as(MAYA), { requestNo: draft.requestNo, vendor: '=cmd|calc', totalAmount: 6000, deliveryDays: 3 }));
  const { csv } = data(await services.exportAuditCsv(as(PRIYA), {}));
  assert.ok(!/(^|,)=cmd/m.test(csv));
});

test('settings: admin saves each step, values are validated, getSettings hides details from non-admins', async () => {
  const { services } = freshInstall();
  const a = as(PRIYA);
  assert.equal((await services.saveSettings(a, { step: 'project', payload: { projectKey: 'not a key', workType: 'Task' } })).error.code, 'VALIDATION');
  data(await services.saveSettings(a, { step: 'project', payload: { projectKey: 'buy', workType: 'Task' } }));
  data(await services.saveSettings(a, { step: 'currency', payload: { code: 'eur', periodType: 'month' } }));
  data(await services.saveSettings(a, { step: 'costCenters', payload: { costCenters: [{ code: 'ops', name: 'Operations', ownerAccountId: OMAR, groups: ['ops'], budget: 1000 }] } }));
  data(await services.saveSettings(a, { step: 'policy', payload: { financeAbove: 100, twoQuotesAbove: 50, threeQuotesAbove: 500 } }));
  const saved = data(await services.saveSettings(a, { step: 'roles', payload: { defaultFinanceAccountId: SANA, reminderHours: 24, matchTolerancePct: 1 } }));
  assert.equal(saved.complete, true);
  const admin = data(await services.getSettings(a, {}));
  assert.equal(admin.currency, 'EUR');
  assert.match(admin.mcpEndpoint, /^https:\/\/mcp\.atlassian\.com\/forge\//);
  assert.deepEqual(admin.settings.costCenters.map((c) => [c.code, c.budget, c.period]), [['OPS', 1000, '2026-12']]);
  const plain = data(await services.getSettings(as(MAYA), {}));
  assert.equal(plain.settings, undefined);
  const policy = data(await services.checkPolicy(as(MAYA), { costCenter: 'Operations', totalAmount: 600 }));
  assert.equal(policy.quotesRequired, 3);
  assert.equal(policy.overBudget, false);
  assert.deepEqual(policy.steps.map((s) => s.role), ['owner', 'finance']);
});
