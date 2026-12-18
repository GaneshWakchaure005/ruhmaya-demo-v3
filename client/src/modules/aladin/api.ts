import { useEffect, useRef, useState } from 'react';

import { api } from '../ruhmaya/api.js';

export type SessionRequest = <T>(path: `/api/${string}`, options?: {
  method?: string; body?: unknown; signal?: AbortSignal;
}) => Promise<T>;

export const sessionRequest: SessionRequest = api;

export type RequestFailure = { status?: number; code?: string; inferenceId?: string };

export function useSessionTask() {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function run(work: (signal: AbortSignal) => Promise<void>, failure: (error: RequestFailure) => void) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      await work(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        failure(error instanceof Error ? error as RequestFailure : {});
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPending(false);
  }

  return { pending, run, cancel };
}
