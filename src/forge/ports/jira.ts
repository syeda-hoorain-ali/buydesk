/**
 * Jira port: every Jira call the services make, implemented with
 * `asApp().requestJira` from @forge/api.
 *
 * Why asApp and not asUser? The service layer decides who may do what from the
 * caller's accountId and the stored request (spec section 11.1), and the same
 * code serves Rovo actions, MCP tools and the UI. The app acts with its own
 * identity and performs those authorization checks itself.
 *
 * Every permission function fails CLOSED: if Jira says no or errors, the answer is "no".
 * Write functions (labels, comments) throw; the error carries `.status` (for
 * example 404 when the work item was deleted) so the service can tell
 * "work item gone" apart from "Jira is down".
 */
// Named imports avoid default-import interop differences in the Forge bundler.
import { asApp, route } from '@forge/api';
import type { RequestProductMethod, Route } from '@forge/api';
import type { RequestStatus } from '../../domain/index';
import type { JiraPort } from '../../service/ports';

/** An error from Jira: `status` is the HTTP status, `detail` the start of the response text. */
interface JiraError extends Error {
  status?: number;
  detail?: string;
}

/** One project with its work types, for the admin page pickers. */
export interface JiraProject {
  key: string;
  name: string;
  workTypes: string[];
}

/** The service's Jira port plus the one call only the admin resolver needs. */
export interface ForgeJiraPort extends JiraPort {
  listProjects(): Promise<JiraProject[]>;
}

/** An Atlassian Document Format node; only the parts we write. */
interface AdfNode {
  type: string;
  text?: string;
  attrs?: { id: string };
}

/** The real transport: Jira REST as the app. Tests pass their own fake instead. */
const defaultRequest: RequestProductMethod = (path, init) => asApp().requestJira(path, init);

/**
 * Call Jira and throw a readable error (with `.status`) on a non-2xx response.
 * T is the JSON the caller expects; writes that answer 204 give null and ignore the result.
 */
async function callJira<T>(request: RequestProductMethod, method: string, path: Route, body?: unknown): Promise<T> {
  const response = await request(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    const err: JiraError = new Error(`Jira ${method} ${path.value} failed: ${response.status}`);
    err.status = response.status;
    err.detail = text.slice(0, 500);
    throw err;
  }
  return response.status === 204 ? (null as T) : response.json();
}

/** Atlassian Document Format paragraph: plain text, optional @mention first. */
function adfParagraph(text: string, mentionAccountId?: string) {
  const content: AdfNode[] = [];
  if (mentionAccountId) content.push({ type: 'mention', attrs: { id: mentionAccountId } }, { type: 'text', text: ' ' });
  content.push({ type: 'text', text });
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content }] };
}

/** The label prefix used for state labels, e.g. bd-pending-approval. */
const STATE_LABEL_PREFIX = 'bd-';

/** A Jira status; category 'done' covers every finished status, whatever its name. */
interface JiraStatus {
  name: string;
  statusCategory?: { key: string };
}

/** One move the workflow offers from the current status. */
interface JiraTransition {
  id: string;
  to: JiraStatus;
}

const CANCELLED_NAMES = ['cancelled', 'canceled', 'withdrawn', "won't do"];
const REJECTED_NAMES = ['rejected', 'declined', 'denied'];
const NEUTRAL_NAMES = ['closed', 'done', 'resolved'];

/**
 * Jira status names (lower case) that fit each way a request can end, best
 * match first. Not going ahead can be shown as either "Cancelled" or
 * "Rejected" when the workflow has only one of them.
 */
const FINISH_NAMES: Partial<Record<RequestStatus, readonly string[]>> = {
  CANCELLED: [...CANCELLED_NAMES, ...REJECTED_NAMES, ...NEUTRAL_NAMES],
  REJECTED: [...REJECTED_NAMES, ...CANCELLED_NAMES, ...NEUTRAL_NAMES],
  CLOSED: ['purchased', 'received', 'completed', ...NEUTRAL_NAMES],
};

/**
 * Pick the move that ends the work item, by status name only. We never fall
 * back to "any finished status": that could mark a cancelled request as
 * "Purchased". Undefined when no name fits.
 */
function pickFinish(transitions: JiraTransition[], state: RequestStatus): JiraTransition | undefined {
  const finished = transitions.filter((t) => t.to.statusCategory?.key === 'done');
  for (const name of FINISH_NAMES[state] ?? []) {
    const match = finished.find((t) => t.to.name.trim().toLowerCase() === name);
    if (match) return match;
  }
  return undefined;
}

/**
 * How long an "is admin?" answer is reused. The port object lives for the whole
 * warm container (it is created once per cold start in runtime.ts), so a plain
 * Map would remember an answer for hours. A few seconds covers one invocation,
 * where the same check can run several times, without hiding a revoked admin.
 */
const ADMIN_CACHE_MS = 10_000;

/** Jira's bulk user API accepts at most this many accountIds per call. */
const USER_BULK_BATCH = 90;

/**
 * @param [options]
 *   `request` replaces asApp().requestJira; only unit tests set it.
 */
export function createJiraPort({ request = defaultRequest }: { request?: RequestProductMethod } = {}): ForgeJiraPort {
  const jira = <T = unknown>(method: string, path: Route, body?: unknown) => callJira<T>(request, method, path, body);
  // accountId -> {value, at}; see ADMIN_CACHE_MS.
  const adminCache = new Map<string, { value: boolean; at: number }>();
  return {
    /** Create the work item for a request. */
    async createIssue({ projectKey, workType, summary, labels, description }) {
      const created = await jira<{ key: string }>('POST', route`/rest/api/3/issue`, {
        fields: {
          project: { key: projectKey },
          issuetype: { name: workType },
          summary,
          labels,
          description: adfParagraph(description || summary),
        },
      });
      return { key: created.key };
    },

    /** Keep exactly one bd-<state> label on the issue (spec section 5). */
    async setStateLabel(issueKey, state) {
      const next = `${STATE_LABEL_PREFIX}${state.toLowerCase().replaceAll('_', '-')}`;
      const issue = await jira<{ fields: { labels?: string[] | null } }>('GET', route`/rest/api/3/issue/${issueKey}?fields=labels`);
      const old = (issue.fields.labels || []).filter((l) => l.startsWith(STATE_LABEL_PREFIX) && l !== next);
      await jira('PUT', route`/rest/api/3/issue/${issueKey}`, {
        update: { labels: [...old.map((remove) => ({ remove })), { add: next }] },
      });
    },

    /**
     * The request ended: move the work item to a finished status. Every site has
     * its own workflow, so we ask Jira which moves exist. No suitable move, or a
     * refusal (for example a required field on the screen), is not an error: the
     * label already shows the state. Outages still throw, so they are retried.
     */
    async finishIssue(issueKey, state) {
      const issue = await jira<{ fields: { status: JiraStatus } }>('GET', route`/rest/api/3/issue/${issueKey}?fields=status`);
      if (issue.fields.status.statusCategory?.key === 'done') return; // already finished, perhaps by a person
      const { transitions } = await jira<{ transitions: JiraTransition[] }>('GET', route`/rest/api/3/issue/${issueKey}/transitions`);
      const move = pickFinish(transitions, state);
      if (!move) {
        console.warn('BuyDesk: the Jira workflow offers no fitting finished status for a request that is', state);
        return;
      }
      try {
        await jira('POST', route`/rest/api/3/issue/${issueKey}/transitions`, { transition: { id: move.id } });
      } catch (err) {
        const status = (err as JiraError).status; // callJira puts the HTTP status on its errors
        if (status !== 400 && status !== 403 && status !== 409) throw err;
        console.warn('BuyDesk: the Jira workflow refused the finished status', status);
      }
    },

    /** Add a comment, optionally mentioning one person. */
    async addComment(issueKey, text, mentionAccountId) {
      await jira('POST', route`/rest/api/3/issue/${issueKey}/comment`, { body: adfParagraph(text, mentionAccountId) });
    },

    /** Names of the Jira groups a user belongs to. */
    async getGroups(accountId) {
      const groups = await jira<{ name: string }[]>('GET', route`/rest/api/3/user/groups?accountId=${accountId}`);
      return groups.map((g) => g.name);
    },

    /**
     * Is the user a Jira administrator (global permission ADMINISTER)?
     * Uses the permission check API rather than group names, because admin
     * rights can come from any group an admin configured.
     * Needs the scope read:permission:jira. Fails closed on any error.
     */
    async isAdmin(accountId) {
      if (!accountId) return false;
      const cached = adminCache.get(accountId);
      if (cached && Date.now() - cached.at < ADMIN_CACHE_MS) return cached.value;
      let value = false;
      try {
        const result = await jira<{ globalPermissions?: string[] } | null>('POST', route`/rest/api/3/permissions/check`, {
          accountId,
          globalPermissions: ['ADMINISTER'],
        });
        value = Array.isArray(result?.globalPermissions) && result.globalPermissions.includes('ADMINISTER');
      } catch {
        // Fail closed and do NOT cache the failure, so the next call retries.
        return false;
      }
      adminCache.set(accountId, { value, at: Date.now() });
      return value;
    },

    /** Can the user browse this work item? Used before showing a request. */
    async canBrowse(accountId, issueKey) {
      try {
        const issue = await jira<{ id: string }>('GET', route`/rest/api/3/issue/${issueKey}?fields=project`);
        const result = await jira<{ projectPermissions?: { issues?: number[] }[] }>('POST', route`/rest/api/3/permissions/check`, {
          accountId,
          projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [Number(issue.id)] }],
        });
        return Array.isArray(result.projectPermissions?.[0]?.issues) && result.projectPermissions[0].issues.length > 0;
      } catch {
        return false; // fail closed
      }
    },

    /** Does the work item still exist? (deleted items cancel the request) */
    async issueExists(issueKey) {
      try {
        await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=summary`);
        return true;
      } catch (err) {
        // callJira throws JiraError; anything else simply has no status.
        if ((err as JiraError).status === 404) return false;
        throw err;
      }
    },

    /**
     * Find the work item of a request by its number, e.g. BD-0001 (used to
     * repair a request whose issue key was not stored). The summary always
     * starts with "[BD-0001]"; the inner escaped quotes make JQL search for the
     * exact phrase. Returns {key} or null when nothing matches.
     */
    async findIssueByRequestNo(requestNo) {
      // Only accept the request-number format, so nothing else can reach the JQL text.
      if (!/^BD-\d+$/.test(String(requestNo))) return null;
      const jql = `labels = buydesk AND summary ~ "\\"[${requestNo}]\\""`;
      const res = await jira<{ issues?: { key: string; fields?: { summary?: string | null } }[] } | null>('GET', route`/rest/api/3/search/jql?jql=${jql}&fields=summary&maxResults=5`);
      // Text search is fuzzy: confirm the summary really starts with the number.
      const hit = (res?.issues || []).find((i) => String(i.fields?.summary || '').startsWith(`[${requestNo}]`));
      return hit ? { key: hit.key } : null;
    },

    /**
     * Display names for many people at once: {accountId: displayName}.
     * Unknown or deleted accounts are simply missing from the result, and a
     * failed batch is skipped, so callers must fall back to the accountId.
     */
    async getUserNames(accountIds) {
      const ids = [...new Set((accountIds || []).filter((id) => typeof id === 'string' && id))];
      const names: Record<string, string> = {};
      for (let i = 0; i < ids.length; i += USER_BULK_BATCH) {
        const batch = ids.slice(i, i + USER_BULK_BATCH);
        // URLSearchParams repeats ?accountId=..&accountId=.. and route`` inserts it already encoded.
        const params = new URLSearchParams({ maxResults: String(batch.length) });
        batch.forEach((id) => params.append('accountId', id));
        try {
          const res = await jira<{ values?: { accountId?: string; displayName?: string }[] } | null>('GET', route`/rest/api/3/user/bulk?${params}`);
          for (const u of res?.values || []) if (u.accountId) names[u.accountId] = u.displayName || u.accountId;
        } catch (err) {
          console.warn('BuyDesk: user name lookup failed', (err as JiraError | undefined)?.status);
        }
      }
      return names;
    },

    /** Projects and work types for the admin page pickers. */
    async listProjects() {
      const res = await jira<{ values: { key: string; name: string; issueTypes?: { name: string }[] }[] }>('GET', route`/rest/api/3/project/search?maxResults=100&expand=issueTypes`);
      return res.values.map((p) => ({ key: p.key, name: p.name, workTypes: (p.issueTypes || []).map((t) => t.name) }));
    },
  };
}
