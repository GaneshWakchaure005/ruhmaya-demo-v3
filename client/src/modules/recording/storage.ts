export const bookedConsentEndpoint = (sessionId: string, audience: 'client' | 'owner') =>
  `/api/${audience}/recording-consent/sessions/${encodeURIComponent(sessionId)}` as const;
export const bookedRecorderEndpoint = (sessionId: string) => bookedConsentEndpoint(sessionId, 'owner') + '/recorder';
export type StorageGrant = { ticket?: string; maxBytes: number; maxDuration: number };
export const recordingUrl = (endpoint: string, ticket: string) => endpoint + '/recordings/' + encodeURIComponent(ticket);

export async function storageRequest(endpoint: string, ticket: string, method: 'POST' | 'PUT' | 'DELETE', body?: Blob, durationMs?: number) {
  const url = recordingUrl(endpoint, ticket) + (method === 'POST' ? '/seal' : '');
  const response = await fetch(url, { method, body, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(method === 'PUT' ? 300000 : 7000),
    headers: body ? { 'Content-Type': 'video/webm', 'X-Recording-Duration-Ms': String(durationMs) } : undefined });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    const failure = new Error(error?.error?.message || 'The recording server is unavailable.');
    if (method === 'POST' && [401,403,404,409].includes(response.status)) failure.name = 'Ineligible';
    throw failure;
  }
}
