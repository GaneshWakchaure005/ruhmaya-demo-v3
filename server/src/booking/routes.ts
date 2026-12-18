import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';
import { BookingError } from './contracts.js';
import { staffStatuses } from './booking.js';
import type { Booking } from './booking.js';
import type { CalendarSync } from './calendar.js';
import type { Email } from './email.js';
import type { Payments } from './payments.js';
import { receiptTypes } from './receipts.js';

type Operations<P> = { booking: Booking<P>; payments: Payments<P>; calendar: CalendarSync<P>; email: Email<P> };
const id = z.string().trim().min(1).max(128);
const instant = z.iso.datetime({ offset: true }).transform(value => Date.parse(value));
const availabilityRange = z.object({ from: instant, to: instant }).transform(({ from, to }) => ({ start: from, end: to }));
const starts = z.array(instant).min(1).max(4);
const checkout = z.strictObject({ amountMinor: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/) });
const staffList = z.strictObject({ after: id.optional(), status: z.enum(staffStatuses).optional() });
const reviewReceipt = z.strictObject({ decision: z.enum(['approve', 'reject']), reason: z.string().optional() });
const createPurchase = z.strictObject({
  requestKey: id, serviceId: id, intakeId: id.optional(),
  intakeReceiptToken: z.string().regex(/^[a-f0-9]{64}$/).optional(), starts,
}).refine(input => !input.intakeReceiptToken || !!input.intakeId, { path: ['intakeId'] });
const attachIntake = z.strictObject({ intakeId: id, receiptToken: z.string().regex(/^[a-f0-9]{64}$/) });
const raw = express.raw({ type: () => true, limit: '256kb', inflate: false });
const json = express.json({ limit: '24kb' });
const manualPaymentParams = z.strictObject({ purchaseId: id });
const receiptParams = z.strictObject({ purchaseId: id, attemptId: id });
const loggedReceiptParams = z.strictObject({ purchaseId: z.uuid(), attemptId: z.uuid() });
const emptyBody = z.strictObject({});
const rawReceipt = express.raw({ type: [...receiptTypes], limit: '5mb', inflate: false });

const handleBookingError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof BookingError)) return next(error);
  res.status(error.status).json({ error: { code: error.code, details: error.details } });
};

function webhook(req: Request) {
  if (!Buffer.isBuffer(req.body)) throw new BookingError(400, 'raw_callback_required');
  return { headers: req.headers, body: req.body };
}

function receiptContentType(req: Request) {
  const declared = req.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  return receiptTypes.find(type => type === declared);
}

function logReceipt(req: Request, result: string, size?: number) {
  const params = loggedReceiptParams.safeParse(req.params);
  logger.info({ ...params.data, size, type: receiptContentType(req), result });
}

const handleReceiptError: ErrorRequestHandler = (error, req, _res, next) => {
  if (error?.type === 'entity.too.large') {
    logReceipt(req, 'receipt_too_large', typeof error.length === 'number' ? error.length : undefined);
    return next(new BookingError(413, 'receipt_too_large'));
  }
  if (error?.type === 'encoding.unsupported') error = new BookingError(415, 'receipt_encoding_not_supported');
  logReceipt(req, error instanceof BookingError ? error.code : error instanceof z.ZodError ? 'validation' : 'upload_failed',
    Buffer.isBuffer(req.body) ? req.body.length : undefined);
  next(error);
};

export function createBookingRouters<P>(operations: Operations<P>, principal: (request: Request) => P | Promise<P>) {
  const { booking, calendar, email, payments } = operations;
  const publicRoutes = express.Router();
  const visitor = express.Router();
  const staff = express.Router();
  const callbacks = express.Router();
  for (const router of [publicRoutes, visitor, staff, callbacks]) {
    router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  }

  publicRoutes.get('/availability/:serviceId', async (req, res) => {
    const range = availabilityRange.parse(req.query);
    const instructorId = id.optional().parse(req.query.instructorId);
    res.json(await booking.availability(await principal(req), id.parse(req.params.serviceId), range, instructorId));
  });

  visitor.post('/purchases/:purchaseId/manual-payment', json, async (req, res) => {
    const { purchaseId } = manualPaymentParams.parse(req.params);
    emptyBody.parse(req.body ?? {});
    res.json(await payments.startManual(await principal(req), purchaseId));
  });
  visitor.post('/purchases/:purchaseId/attempts/:attemptId/receipt', rawReceipt, async (req: Request, res: Response) => {
    const { purchaseId, attemptId } = receiptParams.parse(req.params);
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await payments.submitReceipt(await principal(req), purchaseId, attemptId, bytes,
      receiptContentType(req) ?? '', req.get('X-UPI-UTR'));
    logReceipt(req, 'receipt_received', bytes.length);
    res.json(result);
  }, handleReceiptError);
  visitor.use(json);
  visitor.post('/purchases/:purchaseId/intake', async (req, res) => {
    const input = attachIntake.parse(req.body);
    await booking.attachIntake(await principal(req), id.parse(req.params.purchaseId), input.intakeId, input.receiptToken);
    res.sendStatus(204);
  });
  visitor.post('/purchases', async (req, res) => {
    res.status(201).json(await booking.create(await principal(req), createPurchase.parse(req.body)));
  });
  visitor.post('/purchases/:purchaseId/checkout', async (req, res) => {
    res.json(await payments.checkout(await principal(req), id.parse(req.params.purchaseId), checkout.parse(req.body)));
  });
  visitor.get('/purchases/:purchaseId', async (req, res) => {
    res.json(await booking.result(await principal(req), id.parse(req.params.purchaseId)));
  });
  visitor.get('/sessions/:sessionId/meeting', async (req, res) => {
    res.json(await booking.meeting(await principal(req), id.parse(req.params.sessionId)));
  });

  for (const router of [visitor, staff]) {
    router.get('/sessions/:sessionId/reschedule/availability', async (req, res) => {
      const range = availabilityRange.parse(req.query);
      res.json(await booking.rescheduleAvailability(await principal(req), id.parse(req.params.sessionId), range));
    });
    router.post('/sessions/:sessionId/reschedule', json, async (req, res) => {
      const body = z.strictObject({ start: instant, operationId: id.optional() }).parse(req.body);
      res.json(await booking.reschedule(await principal(req), id.parse(req.params.sessionId), body.start, body.operationId));
    });
    router.post('/sessions/:sessionId/cancel', json, async (req, res) => {
      const body = z.strictObject({ operationId: id.optional() }).parse(req.body ?? {});
      res.json(await booking.cancel(await principal(req), id.parse(req.params.sessionId), body.operationId));
    });
  }

  staff.use(json);
  staff.get('/purchases', async (req, res) => {
    const { after, status } = staffList.parse(req.query);
    res.json(await booking.staffList(await principal(req), after, status));
  });
  staff.get('/purchases/:purchaseId', async (req, res) => {
    res.json(await booking.staff(await principal(req), id.parse(req.params.purchaseId)));
  });
  staff.get('/purchases/:purchaseId/attempts/:attemptId/receipt', async (req, res) => {
    const receipt = await payments.readReceipt(await principal(req), id.parse(req.params.purchaseId), id.parse(req.params.attemptId));
    res.set({
      'Content-Type': receipt.contentType,
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': 'sandbox',
      'X-Frame-Options': 'SAMEORIGIN',
    }).send(receipt.bytes);
  });
  staff.post('/purchases/:purchaseId/attempts/:attemptId/review', async (req, res) => {
    const { decision, reason } = reviewReceipt.parse(req.body);
    res.json(await payments.reviewReceipt(await principal(req), id.parse(req.params.purchaseId), id.parse(req.params.attemptId), decision, reason));
  });
  staff.post('/purchases/:purchaseId/resolve', async (req, res) => {
    const input = z.strictObject({ starts }).parse(req.body);
    const caller = await principal(req);
    const purchaseId = id.parse(req.params.purchaseId);
    await booking.resolve(caller, purchaseId, input.starts);
    res.sendStatus(204);
  });
  staff.post('/purchases/:purchaseId/payments/:attemptId/reconcile', async (req, res) => {
    await payments.reconcile(await principal(req), id.parse(req.params.purchaseId), id.parse(req.params.attemptId));
    res.sendStatus(204);
  });
  staff.get('/schedule', async (req, res) => {
    res.json(await booking.readSchedule(await principal(req)));
  });
  staff.put('/schedule', async (req, res) => {
    res.json(await booking.setSchedule(await principal(req), req.body));
  });
  staff.get('/instructors/:instructorId/schedule', async (req, res) => {
    res.json(await booking.readInstructorSchedule(await principal(req), id.parse(req.params.instructorId)));
  });
  staff.put('/instructors/:instructorId/schedule', async (req, res) => {
    res.json(await booking.setInstructorSchedule(await principal(req), id.parse(req.params.instructorId), req.body));
  });
  staff.get('/calendar/sync', async (req, res) => {
    const range = req.query.from || req.query.to ? availabilityRange.parse(req.query) : undefined;
    res.json(await calendar.readSync(await principal(req), range));
  });
  staff.post('/calendar/sync', async (req, res) => {
    res.json(await calendar.syncNow(await principal(req)));
  });
  staff.post('/sessions/:sessionId/calendar/retry', async (req, res) => {
    await calendar.retry(await principal(req), id.parse(req.params.sessionId));
    res.sendStatus(204);
  });

  callbacks.post('/payment', raw, async (req, res) => {
    await payments.callback(webhook(req));
    res.sendStatus(204);
  });
  callbacks.post('/email', raw, async (req, res) => {
    await email.callback(webhook(req));
    res.sendStatus(204);
  });

  for (const router of [publicRoutes, visitor, staff, callbacks]) router.use(handleBookingError);
  return { public: publicRoutes, visitor, staff, callbacks };
}
