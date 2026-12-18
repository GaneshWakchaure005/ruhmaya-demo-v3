import express from 'express';
import type { ErrorRequestHandler, Request } from 'express';
import { z } from 'zod';
import { BrainerError, errorOf, identifier } from '../brainer/contracts.js';
import { Problem } from '../ruhmaya/http.js';
import { clientTopics, staffCaller } from './assistants.js';
import type { Assistants } from './assistants.js';
import { AladinError, bookingChange, summaryOutput } from './contracts.js';
import type { Caller } from './contracts.js';
import type { FollowUps } from './follow-ups.js';
import type { Summaries } from './summaries.js';

export type ResolveCaller = (request: Request) => Caller | undefined | Promise<Caller | undefined>;
const adminRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('context'), sessionId: identifier }).strict(),
  z.object({ kind: z.literal('draft'), sessionId: identifier }).strict(),
  z.object({ kind: z.literal('schedule'), sessionId: identifier, operationId: z.uuid(), change: bookingChange }).strict()
]);
const errorStatus: Partial<Record<BrainerError['code'], number>> = {
  VALIDATION: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409
};

export function createAladinRouter(services: { assistants: Assistants; summaries: Summaries; followUps: FollowUps }, resolveCaller: ResolveCaller, audience?: 'public' | 'client' | 'owner') {
  const { assistants, summaries, followUps } = services;
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    const site = req.get('sec-fetch-site');
    if (req.method !== 'GET' && req.method !== 'HEAD' && (site === 'cross-site' || site === 'same-site')) {
      throw new BrainerError('FORBIDDEN');
    }
    next();
  });
  router.use(express.json({ limit: '64kb' }));
  if (!audience || audience === 'public') router.post('/visitor', async (req, res) => {
    const { question } = z.object({ question: z.string().trim().min(1).max(500) }).strict().parse(req.body);
    res.json(await assistants.visitor(question));
  });
  if (!audience || audience === 'client') router.post('/client', async (req, res) => {
    const caller = await resolveCaller(req);
    const { topic, ...page } = z.object({
      topic: z.enum(clientTopics), sessionId: identifier.optional(), after: identifier.optional()
    }).strict().parse(req.body);
    res.json(await assistants.client(caller, topic, page));
  });
  if (!audience || audience === 'owner') {
    router.post('/admin', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      const request = adminRequest.parse(req.body);
      if (request.kind === 'schedule') {
        res.json(await assistants.schedule(caller, request.sessionId, request.change, request.operationId));
      } else if (request.kind === 'draft') {
        res.json(await assistants.draft(caller, request.sessionId));
      } else {
        res.json(await assistants.adminContext(caller, request.sessionId));
      }
    });
    router.get('/sessions/:sessionId/summary', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      const summary = await summaries.read(caller, identifier.parse(req.params.sessionId));
      if (!summary) throw new BrainerError('NOT_FOUND');
      res.json(summary);
    });
    router.post('/sessions/:sessionId/summary', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      res.json(await summaries.generate(caller, identifier.parse(req.params.sessionId)));
    });
    router.patch('/sessions/:sessionId/summary', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      const { expectedVersion, summary } = z.object({ expectedVersion: z.uuid(), summary: summaryOutput }).strict().parse(req.body);
      res.json(await summaries.correct(caller, identifier.parse(req.params.sessionId), expectedVersion, summary));
    });
    router.put('/sessions/:sessionId/summary/shared-next-steps', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      const { expectedVersion, indices } = z.strictObject({
        expectedVersion: z.uuid(), indices: z.array(z.number().int().min(0).max(19)).max(20)
      }).parse(req.body);
      res.json(await summaries.publishNextSteps(caller, identifier.parse(req.params.sessionId), expectedVersion, indices));
    });
    router.get('/sessions/:sessionId/follow-ups', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      res.json(await followUps.list(caller, identifier.parse(req.params.sessionId)));
    });
    router.get('/sessions/:sessionId/follow-ups/:id', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      res.json(await followUps.read(caller, identifier.parse(req.params.sessionId), identifier.parse(req.params.id)));
    });
    router.patch('/sessions/:sessionId/follow-ups/:id', async (req, res) => {
      const caller = staffCaller(await resolveCaller(req));
      const { state, expectedRevision } = z.object({
        state: z.enum(['paused', 'cancelled', 'pending']), expectedRevision: z.number().int().positive()
      }).strict().parse(req.body);
      res.json(await followUps.override(caller, identifier.parse(req.params.sessionId), identifier.parse(req.params.id), state, expectedRevision));
    });
  }
  router.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND' } }));
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AladinError) {
      res.status(error.code === 'inference_disabled' ? 503 : 502).json({ error: { code: error.code, inferenceId: error.inferenceId } });
      return;
    }
    if (error instanceof Problem) {
      res.status(error.status).json({ error: { code: error.code } });
      return;
    }
    const code = error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large' ? 'VALIDATION' : errorOf(error).code;
    res.status(error?.type === 'entity.too.large' ? 413 : errorStatus[code] ?? 500).json({ error: { code } });
  };
  router.use(handleError);
  return router;
}
