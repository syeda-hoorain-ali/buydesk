/**
 * Jira port: every Jira call the services make, implemented with
 * `asApp().requestJira` from @forge/api.
 *
 * Why asApp and not asUser? The service layer decides who may do what from the
 * caller's accountId and the stored request (spec section 11.1), and the same
 * code serves Rovo actions, MCP tools and the UI. The app acts with its own
 * identity and performs those authorization checks itself.
 *
 * Every function fails CLOSED: if Jira says no or errors, the answer is "no".
 */
import api, { route } from '@forge/api';

/** Call Jira as the app and throw a readable error on a non-2xx response. */
async function jira(method, path, body) {
  const response = await api.asApp().requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    const err = new Error(`Jira ${method} ${path} failed: ${response.status}`);
    err.status = response.status;
    err.detail = text.slice(0, 500);
    throw err;
  }
  return response.status === 204 ? null : response.json();
}

/** Atlassian Document Format paragraph: plain text, optional @mention first. */
function adfParagraph(text, mentionAccountId) {
  const content = [];
  if (mentionAccountId) content.push({ type: 'mention', attrs: { id: mentionAccountId } }, { type: 'text', text: ' ' });
  content.push({ type: 'text', text });
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content }] };
}

/** The label prefix used for state labels, e.g. bd-pending-approval. */
const STATE_LABEL_PREFIX = 'bd-';

export function createJiraPort() {
  return {
    /** Create the work item for a request. */
    async createIssue({ projectKey, workType, summary, labels, description }) {
      const created = await jira('POST', route`/rest/api/3/issue`, {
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
      const issue = await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=labels`);
      const old = (issue.fields.labels || []).filter((l) => l.startsWith(STATE_LABEL_PREFIX) && l !== next);
      await jira('PUT', route`/rest/api/3/issue/${issueKey}`, {
        update: { labels: [...old.map((remove) => ({ remove })), { add: next }] },
      });
    },

    /** Add a comment, optionally mentioning one person. */
    async addComment(issueKey, text, mentionAccountId) {
      await jira('POST', route`/rest/api/3/issue/${issueKey}/comment`, { body: adfParagraph(text, mentionAccountId) });
    },

    /** Names of the Jira groups a user belongs to. */
    async getGroups(accountId) {
      const groups = await jira('GET', route`/rest/api/3/user/groups?accountId=${accountId}`);
      return groups.map((g) => g.name);
    },

    /** Is the user a Jira administrator? Checked through group membership. */
    async isAdmin(accountId) {
      try {
        const groups = await this.getGroups(accountId);
        return groups.some((g) => ['jira-administrators', 'site-admins', 'administrators'].includes(g.toLowerCase()));
      } catch {
        return false; // fail closed
      }
    },

    /** Can the user browse this work item? Used before showing a request. */
    async canBrowse(accountId, issueKey) {
      try {
        const issue = await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=project`);
        const result = await jira('POST', route`/rest/api/3/permissions/check`, {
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
        if (err.status === 404) return false;
        throw err;
      }
    },

    /** Projects and work types for the admin page pickers. */
    async listProjects() {
      const res = await jira('GET', route`/rest/api/3/project/search?maxResults=100&expand=issueTypes`);
      return res.values.map((p) => ({ key: p.key, name: p.name, workTypes: (p.issueTypes || []).map((t) => t.name) }));
    },
  };
}
