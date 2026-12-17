// Tests for the final-review fixes: reassignment segregation of duties, the
// dynamic Finance step under crashes, the double-submit race, cost centers
// with no budget, bounded CSV export, the repair scan and soft removal of
// cost centers. Runs on the MySQL-like test database like the other suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERIN, MAYA, OMAR, PRIYA, SANA, as, auditRows, data, demoInstall, mayaDraft,
} from './helpers.js';
import { REPAIR_PAGE } from '../../src/service/jobs.js';
import { AUDIT_EXPORT_MAX_BYTES } from '../../src/service/read.js';

const MIN = 60_000;

/** Rows straight from SQL. */
const rows = (db, sql, ...params) => db.raw.prepare(sql).all(...params);
const requestRow = (db, no) => rows(db, 'SELECT * FROM requests WHERE request_no = ?', no)[0];
const openSteps = (db, no) => rows(db, "SELECT * FROM approval_steps WHERE request_id = ? AND status = 'open'", requestRow(db, no).id);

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

/** The admin page's cost center payload as it is stored now (budgets stay as they are). */
async function currentCostCenters(services) {
  return data(await services.getSettings(as(PRIYA), {})).settings.costCenters.map((c) => ({
    code: c.code, name: c.name, ownerAccountId: c.ownerAccountId, financeAccountId: c.financeAccountId, groups: c.groups,
  }));
}

/** Set the current-period budget of one cost center. */
async function setBudget(services, code, amount) {
  const ccs = await currentCostCenters(services);
  ccs.find((c) => c.code === code).budget = amount;
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: ccs } }));
}

/** A small (owner-only) request by Maya, submitted. */
async function smallPending(services) {
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  const sub = data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  assert.deepEqual(sub.approvalSteps.map((s) => s.role), ['owner']);
  return draft.requestNo;
}

// ---------------------------------------------------------------------------
// 1. reassignStep segregation of duties
// ---------------------------------------------------------------------------

test('reassignStep: never by the requester (even Finance), never to yourself; refusals are audited', async () => {
  const { services, db } = await demoInstall();
  // Sana (Finance) files her own request on DESIGN.
  const own = data(await services.draftRequest(as(SANA), { title: 'Finance tool', description: 'Tool', quantity: 1, unitPrice: 800, needBy: '2026-12-30', costCenter: 'DESIGN' }));
  data(await services.submitRequest(as(SANA), { requestNo: own.requestNo, confirm: true }));
  const refused = await services.reassignStep(as(SANA), { requestNo: own.requestNo, approverAccountId: ERIN, reason: 'Omar is away' });
  assert.equal(refused.error.code, 'FORBIDDEN');
  assert.match(refused.error.message, /You requested/);
  assert.equal(openSteps(db, own.requestNo)[0].approver_account_id, OMAR); // unchanged

  // Priya (admin) cannot hand a step to herself.
  const no = await smallPending(services);
  const self = await services.reassignStep(as(PRIYA), { requestNo: no, approverAccountId: PRIYA, reason: 'I will do it' });
  assert.equal(self.error.code, 'FORBIDDEN');
  assert.match(self.error.message, /yourself/);
  // A reason is still required, and the normal path still works.
  assert.equal((await services.reassignStep(as(PRIYA), { requestNo: no, approverAccountId: ERIN })).error.code, 'VALIDATION');
  data(await services.reassignStep(as(PRIYA), { requestNo: no, approverAccountId: ERIN, reason: 'Omar left' }));

  const refusals = auditRows(db).filter((e) => e.event_type === 'REFUSED' && JSON.parse(e.payload).method === 'reassignStep');
  assert.equal(refusals.length, 3);
});

// ---------------------------------------------------------------------------
// 2. the dynamic Finance step is never skipped
// ---------------------------------------------------------------------------

test('decideRequest: over budget at the last step inserts Finance first; a crash plus the repair job never approves without Finance', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await smallPending(services);
  await setBudget(services, 'DESIGN', 15_000); // remaining is now below zero: the request is over budget
  // Crash right after the decision, before the Finance step is opened.
  crashOnce(db, /^UPDATE approval_steps SET status = \?, opened_at = \?/);
  await assert.rejects(
    () => services.decideRequest(as(OMAR), { requestNo: no, decision: 'approve', comment: 'Needed anyway', confirm: true }),
    /simulated crash/,
  );
  const steps = rows(db, 'SELECT role, status FROM approval_steps WHERE request_id = ? ORDER BY step_no', requestRow(db, no).id);
  assert.deepEqual(steps.map((s) => [s.role, s.status]), [['owner', 'approved'], ['finance', 'waiting']]);
  // The repair job runs in that window: it opens the Finance step, it does NOT approve.
  clock.advance(11 * MIN);
  assert.deepEqual(data(await services.repairJiraSync()).repaired, [{ requestNo: no, action: 'opened-next-step' }]);
  assert.equal(requestRow(db, no).status, 'PENDING_APPROVAL');
  assert.equal(openSteps(db, no)[0].role, 'finance');
  data(await services.decideRequest(as(SANA), { requestNo: no, decision: 'approve', comment: 'Override: OK', confirm: true }));
  assert.equal(requestRow(db, no).status, 'APPROVED');
});

test('repair job: steps all approved but over budget with no Finance step gets a Finance step, not APPROVED', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await smallPending(services);
  await setBudget(services, 'DESIGN', 15_000);
  // What a crash between "decision recorded" and "Finance step inserted" left behind in older versions.
  db.raw.prepare("UPDATE approval_steps SET status = 'approved', decided_by = ? WHERE request_id = ?").run(OMAR, requestRow(db, no).id);
  clock.advance(11 * MIN);
  const [a, b] = await Promise.all([services.repairJiraSync(), services.repairJiraSync()]);
  const actions = [...data(a).repaired, ...data(b).repaired].map((r) => r.action);
  assert.ok(actions.includes('added-finance-step'));
  assert.equal(requestRow(db, no).status, 'PENDING_APPROVAL');
  const open = openSteps(db, no);
  assert.equal(open.length, 1); // two overlapping runs still leave exactly one
  assert.deepEqual([open[0].role, open[0].approver_account_id], ['finance', SANA]);
  assert.ok(auditRows(db).some((e) => e.event_type === 'FINANCE_OVERRIDE_REQUIRED'));
});

// ---------------------------------------------------------------------------
// 3. double submit
// ---------------------------------------------------------------------------

test('submitRequest: two concurrent confirmed submits leave exactly one open step that listMyApprovals shows', async () => {
  const { services, db } = await demoInstall();
  const draft = await mayaDraft(services, { quantity: 1, unitPrice: 1000 });
  const results = await Promise.all([
    services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }),
    services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.find((r) => !r.ok).error.code, 'CONFLICT');
  assert.equal(requestRow(db, draft.requestNo).status, 'PENDING_APPROVAL');
  assert.equal(openSteps(db, draft.requestNo).length, 1);
  const mine = data(await services.listMyApprovals(as(OMAR), {})).approvals.filter((a) => a.requestNo === draft.requestNo);
  assert.equal(mine.length, 1);
  data(await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'approve', comment: 'ok', confirm: true }));
  assert.equal(requestRow(db, draft.requestNo).status, 'APPROVED');
});

// ---------------------------------------------------------------------------
// 4. no budget
// ---------------------------------------------------------------------------

test('a cost center needs a budget; a request with no budget for its period needs a Finance override', async () => {
  const { services, db } = await demoInstall();
  const ccs = await currentCostCenters(services);
  const refused = await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [...ccs, { code: 'OPS', name: 'Ops', ownerAccountId: OMAR, groups: [] }] } });
  assert.equal(refused.error.code, 'VALIDATION');
  assert.match(refused.error.message, /OPS has no budget/);
  // OPS only has a budget for a later quarter: today nothing applies.
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [...ccs, { code: 'OPS', name: 'Ops', ownerAccountId: OMAR, groups: [], budgets: [{ period: '2027-Q2', amount: 9000 }] }] } }));
  const draft = data(await services.draftRequest(as(MAYA), { title: 'Small thing', description: 'Thing', quantity: 1, unitPrice: 100, needBy: '2026-12-30', costCenter: 'OPS' }));
  const ask = await services.submitRequest(as(MAYA), { requestNo: draft.requestNo });
  assert.equal(ask.error.code, 'CONFIRMATION_REQUIRED');
  assert.match(ask.error.message, /No budget is set/);
  const sub = data(await services.submitRequest(as(MAYA), { requestNo: draft.requestNo, confirm: true }));
  assert.deepEqual(sub.approvalSteps.map((s) => s.role), ['owner', 'finance']);
  const snapshot = JSON.parse(requestRow(db, draft.requestNo).policy_snapshot);
  assert.equal(snapshot.overrideNoteRequired, true);
  assert.ok(snapshot.warnings.some((w) => w.rule === 'BUDGET_NOT_SET'));
  // The approver must write an override note.
  data(await services.decideRequest(as(OMAR), { requestNo: draft.requestNo, decision: 'approve', comment: 'fine', confirm: true }));
  assert.equal((await services.decideRequest(as(SANA), { requestNo: draft.requestNo, decision: 'approve', confirm: true })).error.code, 'VALIDATION');
});

// ---------------------------------------------------------------------------
// 5. CSV byte cap
// ---------------------------------------------------------------------------

test('exportAuditCsv stops at about 4 MB and says where to continue', async () => {
  const { services, db } = await demoInstall();
  const big = JSON.stringify({ note: 'x'.repeat(3000) });
  const insert = db.raw.prepare(`INSERT INTO audit_events (id, seq, occurred_at, actor_account_id, source, event_type, write_call, payload)
    VALUES (?, ?, '2026-12-16 08:00:00.000', ?, 'panel', 'BULK', 0, ?)`);
  for (let i = 0; i < 1800; i += 1) insert.run(`big-${i}`, i + 1, MAYA, big);
  const out = data(await services.exportAuditCsv(as(SANA), {}));
  assert.equal(out.truncated, true);
  assert.ok(out.rows < 1800);
  assert.ok(Buffer.byteLength(out.csv) <= AUDIT_EXPORT_MAX_BYTES);
  assert.equal(out.nextAfterSeq, out.rows); // seqs 1..n were exported
  const rest = data(await services.exportAuditCsv(as(SANA), { afterSeq: out.nextAfterSeq }));
  assert.equal(rest.csv.split('\r\n')[1].split(',')[0], String(out.rows + 1));
});

// ---------------------------------------------------------------------------
// 6. repair scan and round order
// ---------------------------------------------------------------------------

test('repair job: an old broken request is found behind more than one page of healthy ones', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await smallPending(services);
  const id = requestRow(db, no).id;
  db.raw.prepare("UPDATE approval_steps SET status = 'approved', decided_by = ? WHERE request_id = ?").run(OMAR, id);
  // Make the broken request the NEWEST change, behind REPAIR_PAGE + 5 older healthy pending requests.
  const template = requestRow(db, 'BD-0012');
  const cols = Object.keys(template);
  const ins = db.raw.prepare(`INSERT INTO requests (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
  for (let i = 0; i < REPAIR_PAGE + 5; i += 1) {
    const own = { id: `old-${i}`, request_no: `BD-9${String(i).padStart(3, '0')}`, issue_key: null, updated_at: '2026-01-01 00:00:00.000' };
    ins.run(...cols.map((c) => (c in own ? own[c] : template[c])));
    db.raw.prepare("INSERT INTO approval_steps (id, request_id, round_no, step_no, role, approver_account_id, status, opened_at) VALUES (?, ?, 1, 1, 'owner', ?, 'open', '2026-01-01 00:00:00.000')").run(`old-step-${i}`, `old-${i}`, ERIN);
  }
  clock.advance(11 * MIN);
  const repaired = data(await services.repairJiraSync()).repaired;
  assert.deepEqual(repaired, [{ requestNo: no, action: 'completed-decision' }]);
});

test('startNewRound writes the new round before retiring the old one; the repair job leaves a fresh round alone', async () => {
  const { services, db, clock } = await demoInstall();
  const no = await smallPending(services);
  const id = requestRow(db, no).id;
  // Resubmit-like reset (an edit while pending): crash after the new round is
  // inserted but before the old one is superseded.
  clock.advance(11 * MIN);
  crashOnce(db, /^UPDATE approval_steps SET status = \? WHERE id = \? AND status = \?/);
  await assert.rejects(() => services.updateRequest(as(MAYA), { requestNo: no, expectedVersion: requestRow(db, no).version, fields: { justification: 'Changed' } }), /simulated crash/);
  const live = rows(db, 'SELECT round_no, status FROM approval_steps WHERE request_id = ? ORDER BY round_no, step_no', id);
  const newest = Math.max(...live.map((s) => s.round_no));
  // The newest round always has exactly one open step, whatever happened to the old one.
  assert.equal(live.filter((s) => s.round_no === newest && s.status === 'open').length, 1);
  clock.advance(11 * MIN);
  data(await services.repairJiraSync());
  const after = rows(db, "SELECT round_no FROM approval_steps WHERE request_id = ? AND status = 'open'", id);
  assert.ok(after.every((s) => s.round_no === newest));
  assert.equal(data(await services.listMyApprovals(as(OMAR), {})).approvals.filter((a) => a.requestNo === no).length, 1);
});

// ---------------------------------------------------------------------------
// 7. cost center removal
// ---------------------------------------------------------------------------

test('removing a cost center deactivates it and drops its group mapping; requests never lose it', async () => {
  const { services, db } = await demoInstall();
  const ccs = await currentCostCenters(services);
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [...ccs, { code: 'TMP', name: 'Temp', ownerAccountId: OMAR, groups: ['temps'], budget: 500 }] } }));
  const tmp = rows(db, "SELECT * FROM cost_centers WHERE code = 'TMP'")[0];
  // Race: the "is it used?" check passes, then a request is filed before the removal is written.
  const original = db.query;
  let raced = false;
  db.query = async (sql, params) => {
    const result = await original(sql, params);
    if (!raced && /COUNT\(\*\) AS n FROM requests WHERE cost_center_id/.test(sql)) {
      raced = true;
      data(await services.draftRequest(as(MAYA), { title: 'Racing draft', description: 'Race', quantity: 1, unitPrice: 10, needBy: '2026-12-30', costCenter: 'TMP' }));
    }
    return result;
  };
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: ccs } }));
  db.query = original;
  assert.equal(raced, true);
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM cost_center_groups WHERE cost_center_id = ?', tmp.id)[0].n, 0);
  assert.equal(rows(db, 'SELECT is_active FROM cost_centers WHERE id = ?', tmp.id)[0].is_active, 0);
  // No request points at a missing cost center.
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM requests WHERE cost_center_id NOT IN (SELECT id FROM cost_centers)')[0].n, 0);
  // It is gone from pickers and settings, but the racing draft still shows its code.
  assert.equal(data(await services.getSettings(as(PRIYA), {})).settings.costCenters.some((c) => c.code === 'TMP'), false);
  assert.equal((await services.draftRequest(as(MAYA), { title: 'x', description: 'x', quantity: 1, unitPrice: 1, needBy: '2026-12-30', costCenter: 'TMP' })).error.code, 'VALIDATION');
  const listed = data(await services.listRequests(as(MAYA), {})).requests.find((r) => r.title === 'Racing draft');
  assert.ok(listed);
  // Adding the code again reactivates the same row.
  data(await services.saveSettings(as(PRIYA), { step: 'costCenters', payload: { costCenters: [...ccs, { code: 'TMP', name: 'Temp again', ownerAccountId: OMAR, groups: [] }] } }));
  assert.equal(rows(db, "SELECT is_active FROM cost_centers WHERE code = 'TMP'")[0].is_active, 1);
});
