/**
 * Small React hook that loads data from a resolver and exposes loading,
 * error and reload state. Kept in plain .js (no JSX) so it stays readable.
 */
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { toResult } from './actions.js';

/**
 * Call a resolver and return its {ok,data}|{ok:false,error} result, never
 * throwing. Network or bridge failures become an error result.
 *
 * @param {string} name resolver (= service method) name
 * @param {object} [payload]
 */
export async function callService(name, payload = {}) {
  try {
    return toResult(await invoke(name, payload));
  } catch (e) {
    return { ok: false, error: { code: 'NETWORK', message: (e && e.message) || 'Could not reach the app backend.' } };
  }
}

/**
 * Load a resolver on mount and whenever `depsKey` changes.
 *
 * @param {string} name resolver name
 * @param {object} payload request payload (re-sent on reload)
 * @param {string} depsKey change this string to force a reload
 * @returns {{status:'loading'|'ready'|'error', data:any, error:any, reload:Function}}
 */
export function useService(name, payload, depsKey = '') {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const payloadKey = JSON.stringify(payload || {});

  const load = useCallback(async () => {
    // Keep old data on screen during a reload so the UI does not flicker.
    setState((prev) => ({ ...prev, status: prev.data ? 'ready' : 'loading', error: null }));
    const res = await callService(name, JSON.parse(payloadKey));
    if (res.ok) setState({ status: 'ready', data: res.data, error: null });
    else setState((prev) => ({ status: 'error', data: prev.data, error: res.error }));
  }, [name, payloadKey]);

  useEffect(() => {
    load();
  }, [load, depsKey]);

  return { ...state, reload: load };
}
