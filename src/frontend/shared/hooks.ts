/**
 * Small React hook that loads data from a resolver and exposes loading,
 * error and reload state. Kept in plain .ts (no JSX) so it stays readable.
 */
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { toResult } from './actions';
import type { ServiceError, ServiceName, ServicePayload, ServiceResponses, ServiceResult } from './types';

/** What useService knows about one resolver call. */
interface ServiceState<T> {
  status: 'loading' | 'ready' | 'error';
  /** Last data received; kept during a reload and after an error. */
  data: T | null;
  error: ServiceError | null;
}

/**
 * Call a resolver and return its {ok,data}|{ok:false,error} result, never
 * throwing. Network or bridge failures become an error result.
 *
 * @param name resolver (= service method) name
 */
export async function callService<K extends ServiceName>(name: K, payload: ServicePayload = {}): Promise<ServiceResult<ServiceResponses[K]>> {
  try {
    // Cast: toResult checked the envelope; the data inside is our own backend's
    // answer, whose shape per resolver is documented in types.ts.
    return toResult(await invoke(name, payload)) as ServiceResult<ServiceResponses[K]>;
  } catch (e) {
    // Cast: anything can be thrown, so only read `message` when there is one.
    const err = e as Partial<Error> | null | undefined;
    return { ok: false, error: { code: 'NETWORK', message: (err && err.message) || 'Could not reach the app backend.' } };
  }
}

/**
 * Load a resolver on mount and whenever `depsKey` changes.
 *
 * @param name resolver name
 * @param payload request payload (re-sent on reload), or null while a needed
 *   value is not known yet: nothing is sent and the state stays 'loading'
 * @param depsKey change this string to force a reload
 */
export function useService<K extends ServiceName>(name: K, payload: ServicePayload | null, depsKey = ''): ServiceState<ServiceResponses[K]> & { reload: () => Promise<void> } {
  const [state, setState] = useState<ServiceState<ServiceResponses[K]>>({ status: 'loading', data: null, error: null });
  const payloadKey = JSON.stringify(payload);

  const load = useCallback(async () => {
    if (payloadKey === 'null') return; // not ready to ask yet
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
