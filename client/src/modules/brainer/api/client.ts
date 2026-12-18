export type Api = <T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => Promise<T>;

export const managementApi: Api = async (path, init) => {
  const response = await fetch('./api' + path, {
    method: init?.method ?? 'GET', cache: 'no-store', signal: init?.signal,
    headers: init?.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The management API is unavailable.');
  const value = await response.json();
  if (!response.ok) {
    const issues = value.error?.issues?.map((issue: { path: string }) => issue.path).filter(Boolean).join(', ');
    throw new Error((value.error?.message ?? 'The request failed') + (issues ? ' (' + issues + ')' : ''));
  }
  return value;
};
