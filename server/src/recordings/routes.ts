import type { Request, Router } from 'express';
import { RecordingTickets } from './eligibility.js';
import type { Snapshot } from './eligibility.js';
import type { RecordingStorage } from './storage.js';
import type { ConsentScope } from '../recording-consent/store.js';
import { forbidden, missing, Problem, uuid } from '../ruhmaya/http.js';

type Context = { actor: string; scope: ConsentScope };
type Resolve = (req: Request) => Promise<Context>;

// A ticket is bound to both the signed-in operator and the original assignment.
// Manual development sessions retain the creator's access to saved files across restarts.
export function mountRecordingRoutes(router: Router, path: string, storage: RecordingStorage | undefined,
  resolve: Resolve, status: (req: Request, ctx: Context) => Promise<Snapshot>, manual = false) {
  const tickets = new RecordingTickets(storage?.config.duration ?? 7200000);
  const key = (ctx: Context) => JSON.stringify([ctx.actor, ctx.scope.sessionId, ctx.scope.clientId, ctx.scope.assignmentId, ctx.scope.instructorId]);
  router.get(path, async (req, res) => {
    const ctx = await resolve(req);
    const since = Date.now();
    const id = req.get('x-recording-ticket');
    const view = await status(req, ctx).catch(error => {
      if (id) tickets.discard(id, key(ctx));
      throw error;
    });
    if (storage && id) {
      const ticket = tickets.observe(id === 'new' ? id : uuid.parse(id), key(ctx), view, since);
      res.json({ ...view, storage: { ticket, maxDuration: storage.config.duration, maxBytes: storage.config.maxBytes } });
    } else res.json(view);
  });
  const upload = path + '/recordings/:id';
  router.use(upload, async (req, res, next) => {
    res.locals.recordingContext = await resolve(req);
    if (!storage) throw new Problem(503, 'STORAGE_UNAVAILABLE', 'Configure private recording storage to save automatically.');
    uuid.parse(req.params.id);
    next();
  });
  router.post(upload + '/seal', async (req, res) => {
    const ctx: Context = res.locals.recordingContext;
    const id = uuid.parse(req.params.id), since = Date.now();
    tickets.get(id, key(ctx));
    tickets.seal(id, key(ctx), await status(req, ctx), since);
    res.sendStatus(204);
  });
  router.delete(upload, (req, res) => {
    tickets.discard(uuid.parse(req.params.id), key(res.locals.recordingContext));
    res.sendStatus(204);
  });
  router.put(upload, async (req, res) => {
    const ctx: Context = res.locals.recordingContext;
    const id = uuid.parse(req.params.id), binding = key(ctx);
    const ticket = tickets.get(id, binding);
    if (!ticket.sealed || ticket.ended === undefined) throw forbidden();
    const row = await storage!.save(req, id, ctx.scope, ctx.actor, ticket.start, ticket.ended, manual, async () => {
      if (key(await resolve(req)) !== binding) throw forbidden();
      tickets.get(id, binding);
    });
    res.json({ recordingId: id, size: row.size, storageStatus: row.storageStatus });
  });
  router.get(upload, async (req, res) => {
    const ctx: Context = res.locals.recordingContext;
    const id = uuid.parse(req.params.id);
    async function authorizedFile() {
      const row = await storage!.read(id, ctx.actor);
      if (manual !== row.manual || (!manual && (row.sessionId !== ctx.scope.sessionId ||
          row.clientId !== ctx.scope.clientId || row.assignmentId !== ctx.scope.assignmentId || row.instructorId !== ctx.scope.instructorId))) throw missing();
      return row;
    }
    let row = await authorizedFile();
    if (req.query.status === '1') {
      res.json({ mimeType: row.mimeType, conversionStatus: row.conversionStatus ?? null });
      return;
    }
    const send = async () => {
      if (req.query.download === '1') res.attachment(row.relativePath);
      res.set('X-Content-Type-Options', 'nosniff').type(row.mimeType);
      await new Promise<void>((ok, fail) => res.sendFile(row.relativePath, { root: storage!.config.dir }, error => error ? fail(error) : ok()));
    };
    try { await send(); }
    catch (error) {
      // The worker can promote the file after metadata lookup and before sendFile opens it.
      if (res.headersSent || (error as NodeJS.ErrnoException).code !== 'ENOENT' || !row.conversionStatus || row.mimeType !== 'video/webm') throw error;
      row = await authorizedFile();
      if (row.mimeType !== 'video/mp4') throw error;
      await send();
    }
  });
}
