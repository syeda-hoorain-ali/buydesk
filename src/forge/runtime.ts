/**
 * Wires the real (Forge) ports into the service layer, once per cold start.
 * Everything else in src/forge asks this module for the services.
 */
import { createServices } from '../service/index';
import type { Services } from '../service/index';
import { createForgeDb } from '../db/forgeDb';
import { createJiraPort } from './ports/jira';
import { createLlmPort } from './ports/llm';
import { ensureMigrated } from '../db/migrate';

let servicesPromise: Promise<Services> | undefined;

/** Build (and cache) the services. Runs migrations first (spec section 5). */
export function getServices(): Promise<Services> {
  if (!servicesPromise) {
    servicesPromise = (async () => {
      const db = createForgeDb();
      await ensureMigrated();
      return createServices({ db, jira: createJiraPort(), llm: createLlmPort(), clock: { now: () => new Date() } });
    })().catch((err) => {
      servicesPromise = undefined; // allow a retry on the next call
      throw err;
    });
  }
  return servicesPromise;
}

/**
 * Turn an unexpected setup error into the standard error envelope. A schema
 * that is still being created becomes a friendly NOT_CONFIGURED so the UI
 * shows "try again shortly" instead of a generic failure.
 */
export function describeFailure(thrown: unknown): { code: 'NOT_CONFIGURED' | 'INTERNAL'; message: string } {
  // Anything can be thrown; only MigrationPendingError carries this code.
  const err = thrown as { code?: unknown; message: string } | null | undefined;
  if (err?.code === 'MIGRATING') return { code: 'NOT_CONFIGURED', message: err.message };
  return { code: 'INTERNAL', message: 'Something went wrong. Please try again.' };
}
