import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import { createClientFactory } from '../../src/r2store/clients/r2-client.factory.js';
import { composeStorage } from '../../src/r2store/storage.module.js';

export const accountId = '0123456789abcdef0123456789abcdef';
export const env = {
  R2_ENABLED_DOMAINS: 'email',
  R2_ACCOUNT_ID: accountId,
  R2_EMAIL_BUCKET: 'private-email-test',
  R2_EMAIL_ACCESS_KEY_ID: 'example-access-key',
  R2_EMAIL_SECRET_ACCESS_KEY: 'example-secret-key',
};

export const scope = { tenantId: 'tenant-a', projectId: 'project-a' };
export const physicalScope = 'd/email/t/tenant-a/u/~/p/project-a/objects/';
export const mib = 1024 ** 2;

export function response(statusCode, headers = {}, body = '') {
  return { response: {
    statusCode,
    headers,
    body: body instanceof Readable ? body : Readable.from(body ? [Buffer.from(body)] : [], { objectMode: false }),
  } };
}

export function providerError(status, code) {
  return response(status, { 'content-type': 'application/xml' },
    '<Error><Code>' + code + '</Code><Message>private provider diagnostic</Message></Error>');
}

export function harness(handler, {
  overrides = {},
  operations = ['upload', 'get', 'head', 'exists', 'delete', 'list'],
  grants = { mail: { email: operations } },
  telemetry = {},
} = {}) {
  const events = [];
  const requests = [];
  const handles = composeStorage({
    env: { ...env, ...overrides },
    grants,
    telemetry: {
      record: event => events.push(event),
      getCorrelationId: () => 'req-1',
      ...telemetry,
    },
  }, settings => createClientFactory(settings, options => new S3Client({
    ...options,
    requestHandler: {
      metadata: { handlerProtocol: 'http/1.1' },
      handle(request, { abortSignal }) {
        requests.push({ method: request.method, path: request.path, query: { ...request.query } });
        return handler(request, abortSignal);
      },
      destroy() {},
    },
  })));
  return { handles, storage: handles.mail.email, events, requests };
}
