import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { z } from 'zod';
import { attemptCost, usd } from './accounting.js';
import { BrainerError, capabilities, errorOf, identifier, modelId, tiers } from './contracts.js';
import type { ErrorCode } from './contracts.js';
import { evaluationSchema } from './management.js';
import { activeVersion, dayMs } from './repository.js';
import type { Attempt, Principal, Query } from './repository.js';
import type { Runtime } from './runtime.js';

const freeTestChatModel = 'openrouter/free';
const requestKey = z.string().regex(/^[a-f0-9]{64}$/);
const phaseSchema = z.enum(['request', 'response']);
const listSchema = z.object({
  query: identifier.optional(), operationId: identifier.optional(), model: modelId.optional(),
  status: z.enum(['running', 'success', 'error', 'cancelled', 'rejected']).optional(),
  capability: z.enum(capabilities).optional(), tier: z.enum(tiers).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(10000).default(0),
  from: z.coerce.number().int().nonnegative().optional(), to: z.coerce.number().int().nonnegative().optional()
}).strict();
const testChatSchema = z.object({
  tier: z.enum(tiers),
  model: modelId.optional(),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().min(1).max(25_000)
  }).strict()).min(1).max(31)
}).strict().refine(input => input.messages.at(-1)?.role === 'user', { path: ['messages'] });
const statusCodes: Record<ErrorCode, number> = {
  VALIDATION: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, NO_ROUTE: 503, RATE_LIMIT: 429,
  BUDGET: 429, BUSY: 429, CIRCUIT_OPEN: 503, CANCELLED: 499, TIMEOUT: 504, PROVIDER: 502, CAPTURE: 503, INTERNAL: 500
};
const clientDirectory = import.meta.url.endsWith('.ts') ? '../../dist/client/' : '../client/';
export const consolePath = fileURLToPath(new URL(clientDirectory, import.meta.url));

function outputSpeed(attempt?: Attempt) {
  const tokens = attempt?.usage.outputTokens;
  if (tokens === undefined || attempt?.latencyMs === undefined) return undefined;
  const duration = attempt.latencyMs - (attempt.ttftMs ?? 0);
  if (duration > 0) return tokens * 1000 / duration;
}

export function createHttp(runtime: Runtime, assets = consolePath, actorId = (_response: Response) => 'management') {
  const managementActor = (res: Response): Principal => ({ id: actorId(res), role: 'admin' });
  const { repository, admin, storage } = runtime;

  const app = express();
  app.disable('x-powered-by').disable('etag');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
    next();
  });
  app.get('/', (req, res, next) => {
    const path = req.originalUrl.split('?', 1)[0];
    if (!req.baseUrl || path.endsWith('/')) return next();
    const mount = req.baseUrl.replace(/^\/+/, '/');
    res.redirect(308, mount + '/' + req.originalUrl.slice(path.length));
  });
  app.get('/healthz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await repository.ping(); res.json({ status: 'ok' }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  });
  const router = express.Router();
  app.use('/api', router);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    const site = req.get('sec-fetch-site');
    if (req.method !== 'GET' && req.method !== 'HEAD' && (site === 'cross-site' || site === 'same-site')) {
      throw new BrainerError('FORBIDDEN');
    }
    next();
  });
  router.use(express.json({ limit: '1mb', strict: true }));

  router.get('/configuration', async (_req, res) => {
    res.json(await activeVersion(repository));
  });
  router.get('/configuration/history', async (_req, res) => {
    const versions = await repository.find('versions', {}, { sort: { createdAt: -1 }, limit: 100 });
    res.json([...versions.map(({ value: _value, ...version }) => version), { _id: 'initial', createdAt: 0, actor: 'system' }]);
  });
  router.put('/configuration', async (req, res) => {
    const input = z.object({ expectedVersion: identifier, configuration: z.unknown() }).strict().parse(req.body);
    res.json(await admin.changeConfig(managementActor(res).id, input.expectedVersion, input.configuration));
  });
  router.post('/configuration/rollback', async (req, res) => {
    const input = z.object({ expectedVersion: identifier, version: identifier }).strict().parse(req.body);
    res.json(await admin.changeConfig(managementActor(res).id, input.expectedVersion, undefined, input.version));
  });

  let refreshingCatalog: ReturnType<typeof admin.refreshModels> | undefined;
  const refreshCatalog = () => refreshingCatalog ??= admin.refreshModels().finally(() => { refreshingCatalog = undefined; });
  const listModels = () => repository.find('models', {}, { sort: { _id: 1 } });
  router.get('/models', async (_req, res) => {
    let models = await listModels();
    if (!models.length && runtime.providerConfigured && !runtime.memory) {
      await refreshCatalog();
      models = await listModels();
    }
    res.json(models);
  });
  router.post('/models/refresh', async (_req, res) => {
    res.json(await refreshCatalog());
  });

  router.post('/test-chat', async (req, res) => {
    const { tier, model, messages } = testChatSchema.parse(req.body);
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const targetModel = runtime.memory ? model : freeTestChatModel;
      if (!runtime.memory && model && model !== freeTestChatModel) throw new BrainerError('VALIDATION');
      if (targetModel) {
        const entry = await repository.get('models', targetModel);
        if (!entry?.capabilities.includes('text')) throw new BrainerError('VALIDATION');
      }
      const requestId = randomUUID();
      const result = await runtime.inference.run('text', tier, {
        requestId, input: { messages }, signal: controller.signal
      }, undefined, targetModel);
      if (!result) throw new BrainerError('INTERNAL');
      const { output, model: actualModel, provider, usage } = result;
      res.json({ requestId, text: output.text, model: actualModel, provider, usage });
    } finally {
      res.removeListener('close', cancel);
    }
  });

  router.get('/requests', async (req, res) => {
    const filters = listSchema.parse(req.query);
    const query: Query = {};
    if (filters.query) query.requestId = filters.query;
    if (filters.operationId) query['operation.operationId'] = filters.operationId;
    if (filters.model) query.model = filters.model;
    if (filters.capability) query.capability = filters.capability;
    if (filters.tier) query.tier = filters.tier;
    if (filters.status) query.status = filters.status;
    if (filters.from !== undefined || filters.to !== undefined) query.startedAt = { $gte: filters.from, $lte: filters.to };
    const result = await repository.find('requests', query, { sort: { startedAt: -1, _id: 1 }, limit: filters.limit + 1, skip: filters.offset });
    const rows = result.slice(0, filters.limit);
    const payloads = rows.length ? await repository.find('payloads', { requestKey: { $in: rows.map(row => row._id) } }) : [];
    res.json({
      rows: rows.map(row => {
        const { deleteAt: _deletion, retention: _retention, ...request } = row as typeof row & { deleteAt?: Date; retention?: unknown };
        const captures = payloads.filter(payload => payload.requestKey === row._id).map(({ phase, status, attemptNumber }) => ({
          phase, status, attemptNumber
        }));
        return {
          ...request, payloads: captures,
          outputTokensPerSecond: outputSpeed(row.attempts.findLast(attempt => attempt.status === 'success')),
          attempts: row.attempts.map(attempt => ({
            ...attempt, cost: attempt.cost ?? attemptCost(attempt.usage), configVersion: row.configVersion,
            payloadPhases: captures.filter(payload => payload.phase === 'request' || payload.attemptNumber === attempt.number).map(payload => payload.phase)
          }))
        };
      }),
      hasMore: result.length > filters.limit
    });
  });
  router.get('/requests/:id/payload/:phase', async (req, res) => {
    const key = requestKey.parse(req.params.id);
    const phase = phaseSchema.parse(req.params.phase);
    res.json(await storage.read(managementActor(res), key, phase));
  });

  router.get('/usage', async (req, res) => {
    const filters = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).strict().parse(req.query);
    const start = new Date(Date.now() - (filters.days - 1) * dayMs).toISOString().slice(0, 10);
    const rows = await repository.find('usage', { day: { $gte: start } }, { sort: { day: 1 } });
    res.json(rows.map(({ reportedUnits, estimatedUnits, ...row }) => ({
      ...row, reportedUsd: row.reportedSamples ? usd(reportedUnits) : undefined,
      estimatedUsd: row.estimatedSamples ? usd(estimatedUnits) : undefined
    })));
  });
  router.get('/budgets', async (_req, res) => {
    const version = await activeVersion(repository);
    const month = new Date().toISOString().slice(0, 7);
    const ledger = await repository.get('ledgers', month);
    res.json({
      limitUsd: version.value.monthlyBudgetUsd, spentUsd: usd(ledger?.spent ?? 0),
      reservedUsd: usd(ledger?.reserved ?? 0), requestsPerMinute: version.value.requestsPerMinute
    });
  });

  router.get('/prompts', async (_req, res) => {
    res.json(await repository.find('prompts', {}, { sort: { createdAt: -1, _id: 1 }, limit: 100 }));
  });
  router.post('/prompts', async (req, res) => {
    const input = z.object({ name: identifier, template: z.string().min(1).max(200_000) }).strict().parse(req.body);
    res.status(201).json(await admin.publishPrompt(managementActor(res).id, input.name, input.template));
  });
  router.get('/prompts/:id', async (req, res) => res.json(await admin.readPrompt(managementActor(res), z.uuid().parse(req.params.id))));

  router.get('/evaluations', async (_req, res) => {
    res.json(await repository.find('evaluations', {}, { sort: { createdAt: -1 }, limit: 100 }));
  });
  router.post('/evaluations', async (req, res) => {
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      res.status(201).json(await admin.compare(managementActor(res), evaluationSchema.parse(req.body), signal));
    } finally { res.removeListener('close', cancel); }
  });
  router.get('/storage', async (_req, res) => {
    const records = await repository.find('payloads', {}, { sort: { createdAt: -1 }, limit: 100 });
    res.json({
      configured: !!storage.vault, encrypt: storage.vault?.canWrite ?? false, decrypt: storage.vault?.canRead ?? false,
      recent: records.map(({ phase, status, requestKey, createdAt }) => ({ phase, requestKey, status, createdAt }))
    });
  });
  router.get('/health', async (_req, res) => {
    const { vault } = storage;
    const [db, bucket, config, registry] = await Promise.allSettled([
      repository.ping(), vault?.objects.ping(), activeVersion(repository), repository.get('state', 'catalog')
    ]);
    res.json({
      mode: runtime.memory ? 'local' : 'production',
      database: db.status === 'fulfilled' ? 'ok' : 'unavailable',
      objectStorage: !vault ? 'unconfigured' : bucket.status === 'fulfilled' ? 'ok' : 'unavailable',
      encryption: vault?.canWrite ? 'configured' : 'unconfigured',
      configVersion: config.status === 'fulfilled' ? config.value._id : undefined,
      catalogRefreshedAt: registry.status === 'fulfilled' ? registry.value?.value : undefined,
      uptimeSeconds: Math.floor(process.uptime())
    });
  });
  router.use(() => { throw new BrainerError('NOT_FOUND'); });
  app.use(express.static(assets, { index: 'index.html', setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
  const handleError: ErrorRequestHandler = (error, _req: Request, res, next) => {
    if (res.headersSent) return next(error);
    const parseIssue = error && typeof error === 'object' && ['entity.parse.failed', 'entity.too.large'].includes(error.type);
    const problem = parseIssue ? new BrainerError('VALIDATION') : errorOf(error);
    const issues = error instanceof z.ZodError ? error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) : undefined;
    res.status(statusCodes[problem.code]).json({ error: { code: problem.code, message: problem.message, issues } });
  };
  app.use(handleError);
  return app;
}
