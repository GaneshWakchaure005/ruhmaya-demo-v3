import { useEffect, useState } from 'react';
import type { Api } from './client.js';
import { message } from '../../../shared/lib/format.js';

export function useData<T>(api: Api, path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: !!path });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setState({ loading: true });
    api<T>(path, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setState({ data, loading: false }); },
      error => { if (!controller.signal.aborted) setState({ error: message(error), loading: false }); }
    );
    return () => controller.abort();
  }, [api, path, version]);
  return { ...state, reload: () => setVersion(value => value + 1) };
}
