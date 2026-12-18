export const StorageErrorCode = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  ACCESS_DENIED: 'ACCESS_DENIED',
  NOT_FOUND: 'NOT_FOUND',
  SIZE_LIMIT_EXCEEDED: 'SIZE_LIMIT_EXCEEDED',
  TIMEOUT: 'TIMEOUT',
  RATE_LIMITED: 'RATE_LIMITED',
  UNAVAILABLE: 'UNAVAILABLE',
  CONFLICT: 'CONFLICT',
  STORAGE_ERROR: 'STORAGE_ERROR',
});

const messages = {
  INVALID_INPUT: 'Invalid storage input.',
  ACCESS_DENIED: 'Storage access denied.',
  NOT_FOUND: 'Storage object not found.',
  SIZE_LIMIT_EXCEEDED: 'Upload exceeds the allowed size.',
  TIMEOUT: 'Storage operation timed out or was cancelled.',
  RATE_LIMITED: 'Storage request was rate limited.',
  UNAVAILABLE: 'Storage service is unavailable.',
  CONFLICT: 'Storage operation conflicted with the current state.',
  STORAGE_ERROR: 'Storage operation failed.',
};

export class StorageError extends Error {
  constructor(code, { retryable = false, context, message = messages[code] } = {}) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.retryable = retryable;
    if (context) this.context = Object.freeze(context);
  }
}

export function invalidInput(message) {
  return new StorageError(StorageErrorCode.INVALID_INPUT, { message });
}

export function abortError(signal) {
  if (signal.reason instanceof StorageError) return signal.reason;
  return new StorageError(StorageErrorCode.TIMEOUT);
}

export function createDeadline(timeoutMs, signal) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw invalidInput('signal must be an AbortSignal.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new StorageError(StorageErrorCode.TIMEOUT, { retryable: true }));
  }, timeoutMs);
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    clear: () => clearTimeout(timer),
  };
}

export function isMissingObject(error) {
  return error?.name === 'NoSuchKey';
}

export function normalizeError(error, signal) {
  if (error instanceof StorageError) return error;
  if (signal?.aborted) return abortError(signal);

  const status = error?.$metadata?.httpStatusCode;
  const context = Number.isInteger(status) ? { status } : {};
  const requestId = error?.$metadata?.requestId;
  if (typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
    context.requestId = requestId;
  }

  const { name, code } = error ?? {};
  const codes = StorageErrorCode;
  let normalized = codes.STORAGE_ERROR;
  if (name === 'NoSuchBucket') {
    normalized = codes.UNAVAILABLE;
  } else if (['AbortError', 'TimeoutError', 'RequestTimeout', 'RequestTimeoutException'].includes(name)
      || status === 408 || code === 'ETIMEDOUT') {
    normalized = codes.TIMEOUT;
  } else if (['SlowDown', 'Throttling', 'ThrottlingException', 'TooManyRequests', 'TooManyRequestsException'].includes(name)
      || status === 429 || error?.$retryable?.throttling) {
    normalized = codes.RATE_LIMITED;
  } else if (status === 401 || status === 403
      || ['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'ExpiredToken'].includes(name)) {
    normalized = codes.ACCESS_DENIED;
  } else if (isMissingObject(error) || name === 'NotFound' || status === 404) {
    normalized = codes.NOT_FOUND;
  } else if (name === 'EntityTooLarge' || status === 413) {
    normalized = codes.SIZE_LIMIT_EXCEEDED;
  } else if (['PreconditionFailed', 'ConditionalRequestConflict', 'OperationAborted'].includes(name)
      || status === 409 || status === 412) {
    normalized = codes.CONFLICT;
  } else if (status === 400 || status === 416 || ['InvalidArgument', 'InvalidRange', 'ValidationError'].includes(name)) {
    normalized = codes.INVALID_INPUT;
  } else if (status >= 500 || error?.$retryable
      || ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)) {
    normalized = codes.UNAVAILABLE;
  }
  const retryable = name !== 'NoSuchBucket' && name !== 'AbortError'
    && [codes.TIMEOUT, codes.RATE_LIMITED, codes.UNAVAILABLE].includes(normalized);
  return new StorageError(normalized, { retryable, context });
}
