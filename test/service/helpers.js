/**
 * Test helpers: fake ports and a ready-made BuyDesk install.
 * Not a test file itself (name does not end in .test.js).
 */
import { createMysqlLikeDb } from '../db/mysqlLikeDb.js';
import { createServices } from '../../src/service/index.ts';
import { addDays } from '../../src/domain/index.ts';

/**
 * A fake but correctly SHAPED Atlassian account id ("<prefix>:<uuid>"); the
 * service refuses anything else (for example 'system').
 * @param {number} n distinct number per person
 */
export const accountId = (n) => `712020:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The four demo people of spec section 3, plus someone with no role. */
export const MAYA = accountId(1); // requester, Design group
export const OMAR = accountId(2); // Design cost center owner
export const SANA = accountId(3); // Finance
export const PRIYA = accountId(4); // Procurement and Jira admin
export const ERIN = accountId(5); // Engineering owner
export const MARK = accountId(6); // Marketing owner
export const STRANGER = accountId(7);

export const START = new Date('2026-12-16T09:00:00.000Z');
export const TODAY = '2026-12-16';
export const NEED_BY = addDays(TODAY, 14);

/** A clock the test can move forward. */
export function fakeClock(start = START) {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    advance(ms) { t += ms; },
  };
}

/** The error the real Jira port throws for a missing work item. */
function notFoundError(key) {
  return Object.assign(new Error(`Jira issue ${key} failed: 404`), { status: 404 });
}

/**
 * In-memory Jira that records what the app did. Set `failing = true` to
 * simulate an outage; `calls` counts calls per method; `names` maps account
 * ids to display names; `failAfterCreate = true` makes createIssue create the
 * issue and then throw (a timeout after Jira did the work).
 */
export function fakeJira() {
  const jira = {
    failing: false,
    failAfterCreate: false,
    calls: {},
    names: {},
    inactive: new Set(),
    issues: new Map(), // key -> { summary, labels:Set, comments:[] }
    groups: { [MAYA]: ['design'], [OMAR]: ['design'], [SANA]: [], [PRIYA]: [], [STRANGER]: [] },
    admins: new Set([PRIYA]),
    browse: true,
    next: 1,
    count(method) { jira.calls[method] = (jira.calls[method] ?? 0) + 1; },
    check() { if (jira.failing) throw new Error('Jira is down'); },
    async createIssue({ projectKey, summary, labels, description }) {
      jira.count('createIssue');
      jira.check();
      const key = `${projectKey}-${jira.next++}`;
      jira.issues.set(key, { summary, description, labels: new Set(labels), comments: [] });
      if (jira.failAfterCreate) throw new Error('Jira timed out');
      return { key };
    },
    async setStateLabel(key, state) {
      jira.count('setStateLabel');
      jira.check();
      const issue = jira.issues.get(key);
      if (!issue) throw notFoundError(key);
      for (const l of [...issue.labels]) if (l.startsWith('bd-')) issue.labels.delete(l);
      issue.labels.add(`bd-${state.toLowerCase().replaceAll('_', '-')}`);
    },
    async finishIssue(key, state) {
      jira.count('finishIssue');
      jira.check();
      const issue = jira.issues.get(key);
      if (!issue) throw notFoundError(key);
      issue.finished = state;
    },
    async addComment(key, text, mention) {
      jira.count('addComment');
      jira.check();
      const issue = jira.issues.get(key);
      if (!issue) throw notFoundError(key);
      issue.comments.push({ text, mention });
    },
    async getGroups(id) { jira.count('getGroups'); return jira.groups[id] ?? []; },
    async isAdmin(id) { return jira.admins.has(id); },
    async canBrowse() { return jira.browse; },
    async issueExists(key) { jira.check(); return jira.issues.has(key); },
    async findIssueByRequestNo(requestNo) {
      jira.count('findIssueByRequestNo');
      jira.check();
      for (const [key, issue] of jira.issues) {
        if (issue.labels.has('buydesk') && issue.summary.startsWith(`[${requestNo}]`)) return { key };
      }
      return null;
    },
    async getUserNames(ids) {
      jira.count('getUserNames');
      return Object.fromEntries(ids.filter((id) => jira.names[id]).map((id) => [id, jira.names[id]]));
    },
    async isAccountActive(id) { return !jira.inactive.has(id); },
  };
  return jira;
}

/** LLM fake: returns `text` (or null), records the input it saw. */
export function fakeLlm(text = null) {
  const llm = { text, seen: [], async explainQuotes(data) { llm.seen.push(data); return llm.text; } };
  return llm;
}

/** Context helpers. */
export const as = (accountId, source = 'panel', clientLabel) => ({ accountId, source, ...(clientLabel ? { clientLabel } : {}) });

/** Unwrap a successful envelope or fail the test with the error. */
export function data(result) {
  if (!result.ok) throw new Error(`Expected ok, got ${result.error.code}: ${result.error.message}`);
  return result.data;
}

/**
 * Fresh services with nothing configured. The database is SQLite made to
 * behave like MySQL/TiDB (changed-rows affectedRows, strict DATETIME), so the
 * whole service suite runs with production database semantics.
 */
export function freshInstall() {
  const db = createMysqlLikeDb();
  const jira = fakeJira();
  const llm = fakeLlm();
  const clock = fakeClock();
  let n = 0;
  const services = createServices({ db, jira, llm, clock, newId: () => `id-${String(++n).padStart(5, '0')}` });
  return { db, jira, llm, clock, services };
}

/** Install with the Jira project set and the demo data of spec section 3 loaded. */
export async function demoInstall() {
  const env = freshInstall();
  data(await env.services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'BUY', workType: 'Task' } }));
  data(await env.services.seedDemoData(as(PRIYA), {
    accounts: { requester: MAYA, designOwner: OMAR, engineeringOwner: ERIN, marketingOwner: MARK, finance: SANA, procurement: PRIYA },
  }));
  return env;
}

/** Maya's golden-journey draft: 5 laptops at 1,250, need-by in 14 days. */
export async function mayaDraft(services, extra = {}) {
  return data(await services.draftRequest(as(MAYA, 'rovo'), {
    title: 'Laptops for the design team', description: '5 laptops', quantity: 5, unitPrice: 1250, needBy: NEED_BY, ...extra,
  }));
}

/** Add the three quotes of the golden journey and return their ids by vendor. */
export async function addJourneyQuotes(services, requestNo) {
  const ids = {};
  for (const [vendor, total, days] of [['Vendor A', 6250, 14], ['Vendor B', 5900, 21], ['Vendor C', 6550, 7]]) {
    ids[vendor] = data(await services.addQuote(as(MAYA, 'rovo'), { requestNo, vendor, totalAmount: total, deliveryDays: days, terms: 'Net 30', validUntil: addDays(TODAY, 30) })).quoteId;
  }
  return ids;
}

/** Audit rows straight from the database (for assertions). */
export function auditRows(db) {
  return db.raw.prepare('SELECT * FROM audit_events ORDER BY seq').all();
}
