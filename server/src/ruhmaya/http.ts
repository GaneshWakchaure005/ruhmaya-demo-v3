import type { ErrorRequestHandler, Request } from 'express';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const uuid = z.uuid();
export const text = (max: number) => z.string().trim().min(1).max(max);
export const email = z.string().trim().max(254).pipe(z.email());

export class Problem extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const unauthenticated = () => new Problem(401, 'UNAUTHENTICATED', 'Sign in to continue.');
export const forbidden = () => new Problem(403, 'FORBIDDEN', 'Access denied.');
export const missing = () => new Problem(404, 'NOT_FOUND', 'Record not found.');
export const unavailable = (message: string) => new Problem(503, 'UNAVAILABLE', message);

export function checkOrigin(req: Request, origin?: string, secure = false) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const site = req.get('sec-fetch-site');
  const expected = origin ?? ((secure ? 'https' : req.protocol) + '://' + req.get('host'));
  if (site === 'cross-site' || site === 'same-site' || (req.get('origin') && req.get('origin') !== expected)) throw forbidden();
}

export const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof Problem) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (error instanceof z.ZodError) {
    const issues = error.issues.flatMap<{ path: string; code: string; message: string }>(issue => issue.code === 'unrecognized_keys'
      ? issue.keys.map(key => ({ path: [...issue.path, key].join('.'), code: issue.code, message: 'Unexpected field.' }))
      : [{
        path: issue.path.join('.'),
        code: issue.code === 'custom' && typeof issue.params?.code === 'string' ? issue.params.code : issue.code,
        message: issue.message,
      }]);
    res.status(400).json({ error: { code: 'VALIDATION', message: 'Check the submitted fields.', issues } });
    return;
  }
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
    res.status(error.status).json({ error: { code: 'VALIDATION', message: 'Invalid request body.' } });
    return;
  }
  logger.error({ event: 'ruhmaya_request_failed' });
  res.status(500).json({ error: { code: 'INTERNAL', message: 'The request could not be completed.' } });
};
