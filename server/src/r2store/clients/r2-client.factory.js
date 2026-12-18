import { S3Client } from '@aws-sdk/client-s3';

const quietLogger = { trace() {}, debug() {}, info() {}, warn() {}, error() {} };

export function createClientFactory(settings, makeClient = options => new S3Client(options)) {
  const clients = new Map();
  return ({ endpoint, credentials }) => {
    const key = JSON.stringify([endpoint, credentials.accessKeyId, credentials.secretAccessKey]);
    if (!clients.has(key)) {
      clients.set(key, makeClient({
        endpoint,
        credentials,
        region: 'auto',
        forcePathStyle: true,
        maxAttempts: settings.maxAttempts,
        retryMode: 'standard',
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        logger: quietLogger,
        requestHandler: {
          connectionTimeout: settings.connectionTimeoutMs,
          requestTimeout: settings.requestTimeoutMs,
          socketTimeout: settings.requestTimeoutMs,
          throwOnRequestTimeout: true,
          logger: quietLogger,
        },
      }));
    }
    return clients.get(key);
  };
}
