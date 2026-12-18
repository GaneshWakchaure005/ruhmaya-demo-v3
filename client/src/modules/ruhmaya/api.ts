export type FieldIssue = { path: string; code: string; message: string };
type Problem = { code?: string; message?: string; details?: unknown; issues?: FieldIssue[]; inferenceId?: string };
export type ApiAudience = 'staff' | 'client';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
    readonly details?: unknown, readonly issues: FieldIssue[] = [], readonly inferenceId?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

type Options = Omit<RequestInit, 'body' | 'credentials' | 'redirect'> & {
  body?: unknown;
  audience?: ApiAudience;
  handleExpiry?: boolean;
};

const scopes = { staff: new AbortController(), client: new AbortController() };
export const identityEvents = new EventTarget();

export function resetPrivateRequests(audience: ApiAudience, expired = false) {
  scopes[audience].abort();
  scopes[audience] = new AbortController();
  if (expired) identityEvents.dispatchEvent(new CustomEvent('expired', { detail: audience }));
}

export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (!path.startsWith('/api/') || url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new TypeError('Use an absolute same-origin API path.');
  }
  const { body, signal, audience = url.pathname.startsWith('/api/owner/') ? 'staff'
    : url.pathname.startsWith('/api/client/') ? 'client' : undefined, handleExpiry = true, ...init } = options;
  const scope = audience && scopes[audience];
  const signals = [signal, scope?.signal].filter((value): value is AbortSignal => !!value);
  const combined = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (body !== undefined) headers.set('Content-Type', body instanceof Blob ? body.type : 'application/json');
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers, signal: combined, credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', body: body instanceof Blob ? body : JSON.stringify(body) });
  } catch (error) {
    combined?.throwIfAborted();
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Try again.');
  }
  combined?.throwIfAborted();
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => undefined);
  combined?.throwIfAborted();
  if (!response.ok) {
    const raw = (payload as { error?: Problem | string; details?: unknown; issues?: FieldIssue[] } | undefined);
    const problem = typeof raw?.error === 'object' ? raw.error : undefined;
    const code = problem?.code ?? (typeof raw?.error === 'string' ? raw.error : 'HTTP_' + response.status);
    if (response.status === 401 && audience && handleExpiry) resetPrivateRequests(audience, true);
    throw new ApiError(response.status, code, problem?.message ?? 'The request could not be completed.',
      problem?.details ?? raw?.details, problem?.issues ?? raw?.issues, problem?.inferenceId);
  }
  if (payload === undefined) throw new ApiError(response.status, 'INVALID_RESPONSE', 'The server returned an unexpected response.');
  return payload as T;
}
