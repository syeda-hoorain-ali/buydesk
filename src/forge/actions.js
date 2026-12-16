/**
 * Runtime handlers for the Rovo actions and MCP tools.
 *
 * Every handler:
 *  1. takes the caller's identity from the platform context (never from the
 *     tool inputs, which come from an LLM and can be wrong or injected),
 *  2. calls the matching service method, and
 *  3. returns the same envelope: { ok, data } or { ok:false, error:{code,message} }.
 */
import { ACTIONS } from './actionCatalog.js';
import { getServices } from './runtime.js';

/**
 * Where the platform puts the caller's account id inside an action payload.
 * Spike S1 must confirm the exact field on a real site; both shapes are
 * accepted here so one wrong guess does not break every action.
 */
export function callerFromPayload(payload = {}) {
  const ctx = payload.context ?? {};
  return ctx.accountId ?? ctx.principal?.accountId ?? payload.accountId ?? null;
}

/** Whether the call came in through MCP or Rovo chat, if the runtime says. */
export function sourceFromPayload(payload = {}) {
  const hint = payload.context?.source ?? payload.context?.invocationSource;
  return typeof hint === 'string' && hint.toLowerCase().includes('mcp') ? 'mcp' : 'rovo';
}

/** Build one handler for an action catalog entry. */
export function makeHandler(entry) {
  return async function handler(payload = {}) {
    const accountId = callerFromPayload(payload);
    if (!accountId) {
      return { ok: false, data: null, error: { code: 'FORBIDDEN', message: 'Could not tell who is calling. Please sign in and try again.' } };
    }
    const { context, clientLabel, ...input } = payload;
    const ctx = { accountId, source: sourceFromPayload(payload), clientLabel: typeof clientLabel === 'string' ? clientLabel : undefined };
    try {
      const services = await getServices();
      const result = await services[entry.method](ctx, input);
      return result.ok ? { ok: true, data: result.data, error: null } : { ok: false, data: null, error: result.error };
    } catch (err) {
      // Unexpected failure: log the detail, show the agent a safe message.
      console.error(`Action ${entry.key} failed`, err);
      return { ok: false, data: null, error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } };
    }
  };
}

/** Map of handler name -> function. The manifest points at these names. */
export const handlers = Object.fromEntries(ACTIONS.map((a) => [a.method, makeHandler(a)]));
