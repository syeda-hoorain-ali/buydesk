/**
 * Resolver for the UI Kit apps (issue panel, global page, admin page).
 *
 * The frontend calls `invoke('<serviceMethod>', payload)`. We define one
 * resolver function per service method, so the UI, the Rovo agent and the MCP
 * tools all run the exact same rules. Identity always comes from
 * `req.context.accountId`, never from the payload.
 */
import * as resolverModule from '@forge/resolver';
import type { Request } from '@forge/resolver';
import type { MethodName } from '../service/index';
import { getServices, describeFailure } from './runtime';
import { createJiraPort } from './ports/jira';

type ResolverClass = typeof resolverModule.default;

/** Service methods the UI may call. People-only actions are included here: the UI is a person. */
/**
 * The Forge bundler treats this project as ESM (package.json "type": "module"),
 * so a default import of the CommonJS @forge/resolver can arrive wrapped
 * (`{ default: Resolver }`) or double-wrapped. Unwrap `.default` until we hold
 * the class, so this works however the bundler interops.
 */
function unwrapDefault(mod: unknown): ResolverClass {
  // The wrapping depends on the bundler, so it cannot be described exactly; the class is the only function in there.
  let value = mod as { default?: unknown } | ResolverClass;
  while (value && typeof value !== 'function' && value.default) value = value.default as typeof value;
  return value as ResolverClass;
}
const Resolver = unwrapDefault(resolverModule);

export const UI_METHODS: readonly MethodName[] = [
  'getSetupStatus', 'getSettings', 'saveSettings', 'seedDemoData', 'removeDemoData',
  'getBudgetStatus', 'checkPolicy', 'getRequestStatus', 'listMyApprovals', 'listRequests', 'getDashboard',
  'listAudit', 'exportAuditCsv', 'draftRequest', 'addRequestLine', 'updateRequest', 'removeLine', 'cancelRequest',
  'addQuote', 'compareQuotes', 'selectQuote', 'submitRequest', 'decideRequest', 'createPurchaseOrder',
  'recordReceipt', 'acceptVariance', 'reassignStep',
];

export function buildResolver(): ReturnType<InstanceType<ResolverClass>['getDefinitions']> {
  const resolver = new Resolver();

  for (const method of UI_METHODS) {
    resolver.define(method, async ({ payload, context }: Request<Record<string, unknown> | undefined>) => {
      const accountId: string | undefined = context?.accountId;
      if (!accountId) return { ok: false, error: { code: 'FORBIDDEN', message: 'Not signed in.' } };
      try {
        const services = await getServices();
        // Spread payload first so a malicious payload cannot overwrite the identity fields.
        return await services[method]({ accountId, source: 'panel' }, { ...(payload ?? {}) });
      } catch (err) {
        if ((err as { code?: unknown } | undefined)?.code !== 'MIGRATING') console.error(`Resolver ${method} failed`, err);
        return { ok: false, error: describeFailure(err) };
      }
    });
  }

  /** Who is calling and are they an admin? Lets the UI hide buttons (the server still re-checks). */
  resolver.define('whoAmI', async ({ context }: Request) => {
    const accountId: string | undefined = context?.accountId;
    if (!accountId) return { ok: false, error: { code: 'FORBIDDEN', message: 'Not signed in.' } };
    const isAdmin = await createJiraPort().isAdmin(accountId);
    return { ok: true, data: { accountId, isAdmin } };
  });

  /** Projects and work types for the admin page. Admin only. */
  resolver.define('listProjects', async ({ context }: Request) => {
    const jira = createJiraPort();
    if (!context?.accountId || !(await jira.isAdmin(context.accountId))) {
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Admins only.' } };
    }
    return { ok: true, data: await jira.listProjects() };
  });

  return resolver.getDefinitions();
}
