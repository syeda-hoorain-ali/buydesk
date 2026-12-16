/**
 * Test helpers: fake ports and a ready-made BuyDesk install.
 * Not a test file itself (name does not end in .test.js).
 */
import { createSqliteDb } from '../../src/db/sqliteDb.js';
import { createServices } from '../../src/service/index.js';
import { addDays } from '../../src/domain/index.js';

/** The four demo people of spec section 3, plus someone with no role. */
export const MAYA = 'acc-maya'; // requester, Design group
export const OMAR = 'acc-omar'; // Design cost center owner
export const SANA = 'acc-sana'; // Finance
export const PRIYA = 'acc-priya'; // Procurement and Jira admin
export const ERIN = 'acc-erin'; // Engineering owner
export const MARK = 'acc-mark'; // Marketing owner
export const STRANGER = 'acc-stranger';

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

/** In-memory Jira that records what the app did. Set `failing = true` to simulate an outage. */
export function fakeJira() {
  const jira = {
    failing: false,
    issues: new Map(), // key -> { summary, labels:Set, comments:[] }
    groups: { [MAYA]: ['design'], [OMAR]: ['design'], [SANA]: [], [PRIYA]: [], [STRANGER]: [] },
    admins: new Set([PRIYA]),
    browse: true,
    next: 1,
    check() { if (jira.failing) throw new Error('Jira is down'); },
    async createIssue({ projectKey, summary, labels }) {
      jira.check();
      const key = `${projectKey}-${jira.next++}`;
      jira.issues.set(key, { summary, labels: new Set(labels), comments: [] });
      return { key };
    },
    async setStateLabel(key, state) {
      jira.check();
      const issue = jira.issues.get(key);
      for (const l of [...issue.labels]) if (l.startsWith('bd-')) issue.labels.delete(l);
      issue.labels.add(`bd-${state.toLowerCase().replaceAll('_', '-')}`);
    },
    async addComment(key, text, mention) {
      jira.check();
      jira.issues.get(key).comments.push({ text, mention });
    },
    async getGroups(id) { return jira.groups[id] ?? []; },
    async isAdmin(id) { return jira.admins.has(id); },
    async canBrowse() { return jira.browse; },
    async issueExists(key) { return jira.issues.has(key); },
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

/** Fresh services with nothing configured. */
export function freshInstall() {
  const db = createSqliteDb();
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
