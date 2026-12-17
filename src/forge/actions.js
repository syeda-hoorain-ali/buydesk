/**
 * Runtime handlers for the Rovo actions and MCP tools.
 *
 * Every handler:
 *  1. takes the caller's identity ONLY from the platform's second function
 *     argument (`context.principal.accountId`). Tool inputs come from an LLM or
 *     an external client and can say anything, so they are never trusted,
 *  2. passes only the inputs declared in the action catalog to the service,
 *  3. calls the matching service method, and
 *  4. returns the same envelope: { ok, data, error }.
 *
 * The 7 MCP tools are registered as separate action keys ("<key>-mcp") that
 * map to separate handlers with the source hard-coded to 'mcp', so a caller
 * cannot pretend to be a person in Rovo chat (or the reverse).
 */
import { ACTIONS, MCP_ACTIONS } from './actionCatalog.js';

/**
 * Where services come from. Loaded lazily so unit tests can import this file
 * without the Forge runtime, and replaceable in tests via setServicesLoader.
 */
let loadServices = async () => {
  const { getServices } = await import('./runtime.js');
  return getServices();
};
export function setServicesLoader(fn) {
  loadServices = fn;
}

/** The caller's account id, from the trusted platform context only. */
export function callerFromContext(context) {
  const id = context?.principal?.accountId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** Keep only inputs the action declares; drop everything else (accountId, context, ...). */
export function pickDeclaredInputs(entry, payload = {}) {
  const input = {};
  for (const name of Object.keys(entry.inputs)) {
    if (payload[name] !== undefined && payload[name] !== null) input[name] = payload[name];
  }
  return input;
}

/**
 * Build one handler for an action catalog entry.
 * @param {object} entry catalog entry
 * @param {'rovo'|'mcp'} source hard-coded invocation source
 */
export function makeHandler(entry, source) {
  return async function handler(payload = {}, context = {}) {
    const accountId = callerFromContext(context);
    if (!accountId) {
      return { ok: false, data: null, error: { code: 'FORBIDDEN', message: 'Could not tell who is calling. Please sign in and try again.' } };
    }
    const input = pickDeclaredInputs(entry, payload);
    // clientLabel is informational only (audit display), never used for access decisions.
    const clientLabel = typeof input.clientLabel === 'string' ? input.clientLabel.slice(0, 60) : undefined;
    delete input.clientLabel;
    const ctx = { accountId, source, clientLabel };
    try {
      const services = await loadServices();
      // MCP twins have their own handler name but share the service method.
      const result = await services[entry.serviceMethod ?? entry.method](ctx, input);
      return result.ok ? { ok: true, data: result.data, error: null } : { ok: false, data: null, error: result.error };
    } catch (err) {
      // Unexpected failure: log the detail, show the agent a safe message.
      if (err?.code !== 'MIGRATING') console.error(`Action ${entry.key} failed`, err);
      const { describeFailure } = await import('./runtime.js');
      return { ok: false, data: null, error: describeFailure(err) };
    }
  };
}

/** Handler name -> function for the Rovo agent actions (source 'rovo'). */
export const handlers = Object.fromEntries(ACTIONS.map((a) => [a.method, makeHandler(a, 'rovo')]));

/** Handler name -> function for the MCP twins (source 'mcp'). */
export const mcpHandlers = Object.fromEntries(MCP_ACTIONS.map((a) => [a.method, makeHandler(a, 'mcp')]));
