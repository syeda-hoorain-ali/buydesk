/**
 * Wires the real (Forge) ports into the service layer, once per cold start.
 * Everything else in src/forge asks this module for the services.
 */
import { createServices } from '../service/index.js';
import { createForgeDb } from '../db/forgeDb.js';
import { createJiraPort } from './ports/jira.js';
import { createLlmPort } from './ports/llm.js';
import { ensureMigrated } from '../db/migrate.js';

let servicesPromise;

/** Build (and cache) the services. Runs migrations first (spec section 5). */
export function getServices() {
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
