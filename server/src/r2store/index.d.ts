import type { Readable } from 'node:stream';

export type StorageOperation = 'upload' | 'get' | 'head' | 'exists' | 'delete' | 'list' | 'copy' | 'getSignedDownloadUrl';
export type StorageScope = { tenantId: string; userId?: string; projectId?: string };
type Grant = readonly StorageOperation[] | {
  operations: readonly StorageOperation[];
  objectPrefixes: readonly string[];
};
type Operation = { scope?: StorageScope; signal?: AbortSignal };
type ObjectOperation = Operation & { key: string };
type ObjectMetadata = {
  size?: number;
  contentType?: string;
  etag?: string;
  lastModified?: Date;
  metadata: Record<string, string>;
};

export interface StorageHandle {
  upload(params: ObjectOperation & {
    body: Uint8Array | string | Readable;
    contentType?: string;
    contentLength?: number;
    metadata?: Record<string, string>;
    cacheControl?: string;
    ifAbsent?: boolean;
  }): Promise<{ status: 'uploaded'; key: string; size: number; contentType?: string; etag?: string }>;
  get(params: ObjectOperation & {
    range?: { start: number; end?: number } | { suffix: number };
  }): Promise<ObjectMetadata & { status: 'found'; key: string; body: Readable; contentRange?: string }>;
  head(params: ObjectOperation): Promise<ObjectMetadata & { status: 'found'; key: string }>;
  exists(params: ObjectOperation): Promise<boolean>;
  delete(params: ObjectOperation): Promise<{ status: 'deleted'; key: string }>;
  list(params: Operation & { prefix?: string; cursor?: string; limit?: number }): Promise<{
    status: 'listed';
    objects: { key: string; size?: number; etag?: string; lastModified?: Date }[];
    cursor?: string;
  }>;
  copy(params: Operation & { sourceKey: string; destinationKey: string }): Promise<{
    status: 'copied'; key: string; etag?: string; lastModified?: Date;
  }>;
  getSignedDownloadUrl(params: ObjectOperation & { expiresIn?: number }): Promise<{
    status: 'signed'; key: string; url: string; expiresIn: number;
  }>;
}

type StorageCode = 'INVALID_INPUT' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'SIZE_LIMIT_EXCEEDED' | 'TIMEOUT'
  | 'RATE_LIMITED' | 'UNAVAILABLE' | 'CONFLICT' | 'STORAGE_ERROR';
type ErrorContext = Readonly<{ status?: number; requestId?: string }>;
export const StorageErrorCode: Readonly<{ [Code in StorageCode]: Code }>;
export class StorageError extends Error {
  constructor(code: StorageCode, options?: { retryable?: boolean; context?: ErrorContext; message?: string });
  readonly code: StorageCode;
  readonly retryable: boolean;
  readonly context?: ErrorContext;
}

export function createStorageModule<Grants extends Record<string, Record<string, Grant>>>(options?: {
  env?: NodeJS.ProcessEnv;
  grants?: Grants;
  telemetry?: { record?: (event: Record<string, unknown>) => void; getCorrelationId?: () => string | undefined };
}): { readonly [Consumer in keyof Grants]: { readonly [Domain in keyof Grants[Consumer]]: StorageHandle } };
