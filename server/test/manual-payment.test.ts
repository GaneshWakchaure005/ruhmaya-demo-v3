import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import express from 'express';
import { MongoClient } from 'mongodb';
import { createBooking, createBookingRouters, createMongoBookingStore, day, minute } from '../src/booking/index.js';
import type { BookingStore } from '../src/booking/index.js';
import { ruhmayaNotices } from '../src/booking/ruhmaya-notices.js';
import { handleError } from '../src/ruhmaya/http.js';
import { iso, setup, signed, start } from './fixtures/booking.js';
import type { Caller } from './fixtures/booking.js';

const settings = { upiId: 'ruhmaya@upi', payeeName: 'RUHMAYA Life', qrFileId: 'private-qr' };
const ownerEmail = 'ruhmaya.life@gmail.com';
const paymentNotice = ruhmayaNotices({ origin: 'https://ruhmaya.life', ownerEmail }).paymentNotice;
const createdAt = start - day;
const jpeg = Buffer.from('ffd8ff', 'hex');
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const webp = Buffer.from('RIFF\0\0\0\0WEBP');
const pdf = Buffer.from('%PDF-1.7');

async function fixture(store?: BookingStore, withSettings = true) {
  const f = await setup(store);
  Object.assign(f.dependencies.policy, { unpaidMinutes: 30, ownerEmail, paymentNotice });
  f.dependencies.paymentSettings = withSettings ? async () => settings : undefined;
  f.setPrice(120_000);
  const { purchaseId, expiresAt } = await f.booking.create('alice', { serviceId: 'clarity', requestKey: 'manual-payment', starts: [start] });
  const startPayment = (caller: Caller = 'alice') => f.payments.startManual(caller, purchaseId);
  const upload = (attemptId: string, bytes = png, type = 'image/png', utr?: string, caller: Caller = 'alice') =>
    f.payments.submitReceipt(caller, purchaseId, attemptId, bytes, type, utr);
  return { ...f, purchaseId, expiresAt, startPayment, upload };
}

async function mount(t: TestContext, f: Awaited<ReturnType<typeof fixture>>) {
  const app = express();
  const { visitor } = createBookingRouters(f, req => (req.get('x-fixture-user') as Caller) ?? 'anonymous');
  app.use('/api/booking', visitor);
  app.use(handleError);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const path = `http://127.0.0.1:${address.port}/api/booking/purchases/${f.purchaseId}`;
  return (suffix: string, caller: Caller = 'alice', bytes?: Buffer, type?: string, utr?: string) => fetch(path + suffix, {
    method: suffix ? 'POST' : 'GET', body: bytes && new Uint8Array(bytes),
    headers: { 'x-fixture-user': caller, ...(type && { 'Content-Type': type }), ...(utr !== undefined && { 'X-UPI-UTR': utr }) },
  });
}

test('start returns UPI id, payee, amount, reference and UPI link for the purchase owner', async t => {
  const f = await fixture();
  const request = await mount(t, f);
  const response = await request('/manual-payment');
  assert.equal(response.status, 200);
  const payment = await response.json();
  assert.deepEqual(payment, {
    attemptId: payment.attemptId, reference: payment.reference, amountMinor: 120_000, currency: 'INR',
    upiId: settings.upiId, payeeName: settings.payeeName, qrUrl: '/api/ruhmaya/payment-settings/qr?version=private-qr',
    expiresAt: iso(start), upiLink: payment.upiLink,
  });
  assert.match(payment.reference, /^RM-[A-Z2-9]{6}$/);
  const link = new URL(payment.upiLink);
  assert.equal(link.protocol, 'upi:');
  assert.equal(link.hostname, 'pay');
  assert.deepEqual(Object.fromEntries(link.searchParams), {
    pa: settings.upiId, pn: settings.payeeName, am: '1200.00', cu: 'INR', tn: payment.reference,
  });
  const stored = await f.store.get('payments', payment.attemptId);
  assert.equal(stored?.providerAttemptId, 'manual:' + payment.attemptId);
  assert.equal(stored?.status, 'pending');
  assert.equal(f.providerCheckouts.size, 0);
});

test('start twice returns the same attempt and subsequent attempts keep the reference', async () => {
  const f = await fixture();
  const [first, repeated] = await Promise.all([f.startPayment(), f.startPayment()]);
  assert.deepEqual(first, repeated);
  assert.equal((await f.store.find('payments')).length, 1);
  const prior = (await f.store.get('payments', first.attemptId))!;
  await f.store.put('payments', { ...prior, status: 'failed' });
  const retry = await f.startPayment();
  assert.notEqual(retry.attemptId, first.attemptId);
  assert.equal(retry.reference, first.reference);
  f.dependencies.policy.maxPaymentAttempts = 2;
  const exhausted = (await f.store.get('payments', retry.attemptId))!;
  await f.store.put('payments', { ...exhausted, status: 'failed' });
  await assert.rejects(f.startPayment(), { status: 409, code: 'payment_retries_exhausted' });
});

test('start without UPI settings fails with payments_unavailable', async () => {
  const f = await fixture(undefined, false);
  await assert.rejects(f.startPayment(), { status: 503, code: 'payments_unavailable' });
  f.dependencies.paymentSettings = async () => ({ upiId: settings.upiId, payeeName: settings.payeeName });
  await assert.rejects(f.startPayment(), { status: 503, code: 'payments_unavailable' });
  assert.deepEqual(await f.store.find('payments'), []);
});

test('start on an expired hold fails with checkout_closed and an expired hold rejects uploads', async () => {
  const f = await fixture();
  const attempt = await f.startPayment();
  f.setClock(Date.parse(f.expiresAt));
  await assert.rejects(f.startPayment(), { status: 409, code: 'checkout_closed' });
  await assert.rejects(f.upload(attempt.attemptId), { status: 409, code: 'checkout_closed' });
  const result = await f.booking.result('alice', f.purchaseId);
  assert.equal(result.expiresAt, f.expiresAt);
  assert.equal(result.sessions[0].status, 'expired');
  assert.equal(result.nextAction, 'contact_staff');
  assert.deepEqual(await f.store.find('receipts'), []);
});

test('manual start uses the gateway checks for changed prices and service terms', async () => {
  const f = await fixture();
  f.setPrice(130_000);
  await assert.rejects(f.startPayment(), { status: 409, code: 'quote_changed', details: { amountMinor: 130_000, currency: 'INR' } });
  f.setPrice(120_000);
  const catalogue = f.dependencies.catalogue;
  f.dependencies.catalogue = async id => ({ ...(await catalogue(id))!, durationMinutes: 90 });
  await assert.rejects(f.startPayment(), { status: 409, code: 'service_terms_changed' });
});

test('JPEG, PNG, WebP and PDF receipts are accepted by magic bytes', async t => {
  const f = await fixture();
  const request = await mount(t, f);
  const { attemptId } = await f.startPayment();
  for (const [type, bytes] of [['image/jpeg', jpeg], ['image/png', png], ['image/webp', webp], ['application/pdf', pdf]] as const) {
    const response = await request(`/attempts/${attemptId}/receipt`, 'alice', bytes, type);
    assert.equal(response.status, 200);
    await response.json();
    const [file] = await f.store.find('receipts');
    assert.equal(file.contentType, type);
    assert.equal(file.size, bytes.length);
    assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'));
  }
});

test('HTML renamed to PNG is rejected with 422 receipt_type_not_allowed', async () => {
  const f = await fixture();
  const { attemptId } = await f.startPayment();
  for (const [bytes, type] of [[Buffer.from('<html></html>'), 'image/png'], [png, 'image/jpeg'],
    [png, 'application/octet-stream'], [Buffer.alloc(0), 'image/png']] as const) {
    await assert.rejects(f.upload(attemptId, bytes, type), { status: 422, code: 'receipt_type_not_allowed' });
  }
  assert.deepEqual(await f.store.find('receipts'), []);
});

test('a 6 MB body is rejected with 413 by the parser before anything is stored', async t => {
  const f = await fixture();
  const request = await mount(t, f);
  const { attemptId } = await f.startPayment();
  const service = t.mock.method(f.payments, 'submitReceipt');
  const bytes = Buffer.alloc(6 * 1024 * 1024);
  png.copy(bytes);
  const response = await request(`/attempts/${attemptId}/receipt`, 'alice', bytes, 'image/png');
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, 'receipt_too_large');
  assert.equal(service.mock.callCount(), 0);
  assert.deepEqual(await f.store.find('receipts'), []);
  assert.equal((await f.store.get('purchases', f.purchaseId))?.expiresAt, Date.parse(f.expiresAt));
});

test('bad UTR is rejected, a 12-digit UTR is stored, and private receipt fields never appear in the client view', async t => {
  const f = await fixture();
  const request = await mount(t, f);
  const { attemptId } = await f.startPayment();
  const path = `/attempts/${attemptId}/receipt`;
  const bad = await request(path, 'alice', png, 'image/png', '12345678901');
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).error.code, 'invalid_utr');
  const utr = '012345678901';
  const good = await request(path, 'alice', png, 'image/png', utr);
  assert.equal(good.status, 200);
  const receipt = (await f.store.get('payments', attemptId))!.receipt!;
  assert.equal(receipt.utr, utr);
  for (const body of [await good.text(), await (await request('')).text()]) {
    for (const privateField of [utr, receipt.fileId, receipt.sha256, '"utr"', '"sha256"', '"fileId"']) {
      assert.equal(body.includes(privateField), false);
    }
  }
});

test('re-upload replaces the file and deletes the old one', async () => {
  const f = await fixture();
  const { attemptId } = await f.startPayment();
  await f.upload(attemptId);
  const first = (await f.store.get('payments', attemptId))!.receipt!;
  f.setClock(createdAt + minute);
  await f.upload(attemptId, pdf, 'application/pdf');
  const latest = (await f.store.get('payments', attemptId))!.receipt!;
  assert.notEqual(latest.fileId, first.fileId);
  assert.equal(latest.uploadedAt, createdAt + minute);
  assert.equal(await f.store.get('receipts', first.fileId), undefined);
  assert.equal((await f.store.get('receipts', latest.fileId))?.contentType, 'application/pdf');
});

test('upload extends the hold so the expiry sweep keeps the slot until the review deadline', async () => {
  const f = await fixture();
  const { attemptId } = await f.startPayment();
  const uploadedAt = createdAt + 29 * minute;
  f.setClock(uploadedAt);
  const result = await f.upload(attemptId);
  const deadline = uploadedAt + day;
  assert.equal(result.expiresAt, iso(deadline));
  assert.deepEqual((await f.store.get('purchases', f.purchaseId))?.attention, ['receipt_to_verify']);
  const range = { start, end: start + minute };
  f.setClock(createdAt + 30 * minute);
  await f.booking.runDue();
  assert.equal((await f.booking.result('alice', f.purchaseId)).sessions[0].status, 'awaiting_payment');
  assert.equal((await f.booking.availability('bob', 'clarity', range)).slots.length, 0);
  await assert.rejects(f.purchase('bob'), { code: 'slot_unavailable' });
  f.setClock(deadline);
  await f.booking.runDue();
  assert.equal((await f.booking.result('alice', f.purchaseId)).sessions[0].status, 'expired');
});

test('without an upload the hold expires after 30 minutes and the slot is free again', async () => {
  const f = await fixture();
  const range = { start, end: start + minute };
  assert.equal((await f.booking.availability('bob', 'clarity', range)).slots.length, 0);
  await f.startPayment();
  f.setClock(createdAt + 30 * minute);
  await f.booking.runDue();
  assert.equal((await f.booking.result('alice', f.purchaseId)).nextAction, 'upload_receipt');
  assert.equal((await f.booking.availability('bob', 'clarity', range)).slots[0]?.start, iso(start));
  await f.purchase('bob');
});

test('manual start serializes competing claims for legacy purchases created without holds', async () => {
  const f = await fixture(undefined, false);
  const other = await f.purchase('bob');
  f.dependencies.paymentSettings = async () => settings;
  const claims = await Promise.allSettled([f.startPayment(), f.payments.startManual('bob', other.purchaseId)]);
  assert.equal(claims.filter(claim => claim.status === 'fulfilled').length, 1);
  const lost = claims.find(claim => claim.status === 'rejected');
  assert.equal(lost?.reason.code, 'slot_unavailable');
  assert.equal((await f.store.find('purchases', { holdsSlot: true })).length, 1);
});

test('review window is validated and uploading cannot shorten an existing hold', async () => {
  const f = await fixture();
  for (const reviewWindowMinutes of [59, 60.5, 10081]) {
    assert.throws(() => createBooking(f.store, { ...f.dependencies, policy: { ...f.dependencies.policy, reviewWindowMinutes } }),
      /Invalid booking policy/);
  }
  const purchase = (await f.store.get('purchases', f.purchaseId))!;
  const expiresAt = createdAt + 90 * minute;
  await f.store.put('purchases', { ...purchase, holdUntil: expiresAt });
  f.dependencies.policy.reviewWindowMinutes = 60;
  const { attemptId } = await f.startPayment();
  assert.equal((await f.upload(attemptId)).expiresAt, iso(expiresAt));
});

test('upload queues the client and owner emails once, including re-uploads', async () => {
  const f = await fixture();
  const { attemptId } = await f.startPayment();
  await Promise.all([f.upload(attemptId), f.upload(attemptId)]);
  const records = await f.store.find('email', { 'source.type': 'payment', 'source.id': attemptId });
  assert.deepEqual(records.map(mail => mail.to).sort(), ['alice@example.com', ownerEmail]);
  assert.ok(records.every(mail => mail.status === 'queued'));
  await f.email.runDue();
  assert.equal(f.sent.size, 2);
});

test('another client cannot start payment or upload to someone else’s purchase (403)', async t => {
  const f = await fixture();
  const request = await mount(t, f);
  assert.equal((await request('/manual-payment', 'bob')).status, 403);
  const { attemptId } = await f.startPayment();
  assert.equal((await request(`/attempts/${attemptId}/receipt`, 'bob', png, 'image/png')).status, 403);
  assert.deepEqual(await f.store.find('receipts'), []);
});

test('eleventh upload in one hour is rejected with 429 even when files are replaced', async () => {
  const f = await fixture();
  const { attemptId } = await f.startPayment();
  const secondWorker = createBooking(f.store, f.dependencies);
  await Promise.all(Array.from({ length: 10 }, (_, index) => index % 2 ? f.upload(attemptId) :
    secondWorker.payments.submitReceipt('alice', f.purchaseId, attemptId, png, 'image/png')));
  assert.equal((await f.store.find('receipts')).length, 1);
  await assert.rejects(f.upload(attemptId), { status: 429, code: 'too_many_uploads' });
  f.setClock(createdAt + 60 * minute);
  await f.upload(attemptId);
});

test('nextAction is upload_receipt then awaiting_verification even with onboarding pending', async () => {
  const f = await fixture();
  const { attemptId, reference } = await f.startPayment();
  const before = await f.booking.result('alice', f.purchaseId);
  assert.equal(before.nextAction, 'upload_receipt');
  assert.equal(before.onboardingFormPending, true);
  assert.equal(before.payment.method, 'manual_upi');
  assert.equal(before.payment.reference, reference);
  await f.upload(attemptId);
  const after = await f.booking.result('alice', f.purchaseId);
  assert.equal(after.nextAction, 'awaiting_verification');
  assert.equal(after.onboardingFormPending, true);
  assert.equal(after.payment.receiptUploadedAt, iso(createdAt));
});

test('receipt uploads reject unrelated, non-manual and already reviewed attempts', async () => {
  const f = await fixture();
  await assert.rejects(f.upload('unknown'), { status: 409, code: 'receipt_already_reviewed' });
  const other = await f.purchase('bob', [start + 60 * minute]);
  const otherAttempt = await f.payments.startManual('bob', other.purchaseId);
  await assert.rejects(f.upload(otherAttempt.attemptId), { status: 409, code: 'receipt_already_reviewed' });
  const gateway = await f.checkout('alice', f.purchaseId);
  await assert.rejects(f.upload(gateway.attemptId), { status: 409, code: 'receipt_already_reviewed' });
  const { attemptId } = await f.startPayment();
  const attempt = (await f.store.get('payments', attemptId))!;
  await f.store.put('payments', { ...attempt, review: { decision: 'reject', by: 'staff', at: createdAt } });
  await assert.rejects(f.upload(attemptId), { status: 409, code: 'receipt_already_reviewed' });
});

test('old gateway attempts without method still load and keep working', async () => {
  const f = await fixture(undefined, false);
  const attempt = await f.checkout('alice', f.purchaseId);
  assert.equal((await f.store.get('payments', attempt.attemptId))?.method, undefined);
  const result = await f.booking.result('alice', f.purchaseId);
  assert.equal(result.nextAction, 'resume_checkout');
  assert.equal(result.payment.method, 'gateway');
  await f.payments.callback(signed(f.observation(attempt)));
  await f.booking.runDue();
  assert.equal((await f.booking.result('alice', f.purchaseId)).sessions[0].status, 'confirmed');
});

test('MongoDB commits the receipt and hold extension together or rolls both back', {
  skip: !process.env.RUHMAYA_BOOKING_TEST_MONGO,
}, async t => {
  const client = await MongoClient.connect(process.env.RUHMAYA_BOOKING_TEST_MONGO!);
  const database = client.db('ruhmaya_manual_payment_' + randomUUID().replaceAll('-', ''));
  t.after(async () => {
    try { await database.dropDatabase(); } finally { await client.close(); }
  });
  const f = await fixture(await createMongoBookingStore(database));
  const { attemptId } = await f.startPayment();
  const queuePaymentNotice = f.email.queuePaymentNotice.bind(f.email);
  const failure = t.mock.method(f.email, 'queuePaymentNotice', async (...args: Parameters<typeof queuePaymentNotice>) => {
    if (args[3] === 'receipt_to_verify') throw new Error('Simulated write failure');
    await queuePaymentNotice(...args);
  });
  await assert.rejects(f.upload(attemptId), /Simulated write failure/);
  assert.deepEqual(await f.store.find('receipts'), []);
  assert.deepEqual(await f.store.find('receiptUploads'), []);
  assert.deepEqual(await f.store.find('email'), []);
  assert.equal((await f.store.get('payments', attemptId))?.receipt, undefined);
  const rolledBack = await f.store.get('purchases', f.purchaseId);
  assert.equal(rolledBack?.expiresAt, Date.parse(f.expiresAt));
  assert.deepEqual(rolledBack?.attention, []);

  failure.mock.restore();
  await f.upload(attemptId);
  const receipt = (await f.store.get('payments', attemptId))?.receipt;
  assert.ok(receipt);
  const file = await f.store.get('receipts', receipt.fileId);
  assert.ok(file?.data);
  assert.deepEqual(Buffer.from(file.data.value()), png);
  assert.equal((await f.store.get('purchases', f.purchaseId))?.expiresAt, createdAt + day);
  assert.equal((await f.store.find('email')).length, 2);

  const secondStore = await createMongoBookingStore(database);
  const secondWorker = createBooking(secondStore, f.dependencies);
  const uploads = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => index % 2 ? f.upload(attemptId) :
    secondWorker.payments.submitReceipt('alice', f.purchaseId, attemptId, png, 'image/png')));
  assert.equal(uploads.filter(upload => upload.status === 'fulfilled').length, 9);
  assert.equal(uploads.find(upload => upload.status === 'rejected')?.reason.code, 'too_many_uploads');
  assert.equal((await secondStore.find('receipts')).length, 1);
});
