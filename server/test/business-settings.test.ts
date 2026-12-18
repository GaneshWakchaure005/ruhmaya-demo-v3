import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBooking, minute } from '../src/booking/index.js';
import { start } from './fixtures/booking.js';
import { jpeg, openBookingApp, png, publicSettings, staffSettings } from './fixtures/owner-review.js';

test('public settings say unavailable until UPI id, payee and QR are set', async t => {
  const f = await openBookingApp(t);
  const get = async () => (await f.request(publicSettings)).json();
  const unavailable = { available: false, inPersonAvailable: false };
  assert.deepEqual(await get(), unavailable);
  assert.equal((await f.request(publicSettings + '/qr')).status, 404);
  assert.equal((await f.request(staffSettings, 'PUT', f.owner, { revision: 0, upiId: 'ruhmaya@upi' })).status, 200);
  assert.deepEqual(await get(), unavailable);
  assert.equal((await f.blob(staffSettings + '/qr', 'PUT', png, 'image/png', f.owner)).status, 200);
  assert.deepEqual(await get(), unavailable);
  assert.equal((await f.request(staffSettings, 'PUT', f.owner, { revision: 2, payeeName: 'RUHMAYA' })).status, 200);
  assert.deepEqual(await get(), {
    available: true, upiId: 'ruhmaya@upi', payeeName: 'RUHMAYA', qrUrl: publicSettings + '/qr', inPersonAvailable: false,
  });
});

test('bad UPI id is rejected and a good one is saved', async t => {
  const f = await openBookingApp(t);
  assert.equal((await f.request(staffSettings, 'PUT', f.owner, { revision: 0, upiId: 'a@upi' })).status, 400);
  const saved = await f.request(staffSettings, 'PUT', f.owner, { revision: 0, upiId: 'ruh.maya-02@upi' });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).upiId, 'ruh.maya-02@upi');
});

test('QR accepts PNG and JPEG and rejects a PDF and a 3 MB file', async t => {
  const f = await openBookingApp(t);
  const upload = (bytes: Buffer, type: string) => f.blob(staffSettings + '/qr', 'PUT', bytes, type, f.owner);
  for (const [bytes, contentType] of [[png, 'image/png'], [jpeg, 'image/jpeg']] as const) {
    assert.equal((await upload(bytes, contentType)).status, 200);
    const response = await f.request(publicSettings + '/qr');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), contentType);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.equal((await upload(Buffer.from('%PDF-fixture'), 'image/png')).status, 422);
  assert.equal((await upload(Buffer.alloc(3 * 1024 * 1024), 'image/png')).status, 413);
  assert.deepEqual(Buffer.from(await (await f.request(publicSettings + '/qr')).arrayBuffer()), jpeg);
});

async function concurrentSettings(t: Parameters<typeof openBookingApp>[0], mongoUri?: string) {
  const f = await openBookingApp(t, mongoUri);
  await f.configurePayments();
  const edits = await Promise.all(['First tab', 'Second tab'].map(payeeName =>
    f.request(staffSettings, 'PUT', f.owner, { revision: 2, payeeName })));
  assert.deepEqual(edits.map(response => response.status).sort(), [200, 409]);
  assert.equal((await edits.find(response => response.status === 409)!.json()).error.code, 'settings_changed');
  const saved = await edits.find(response => response.status === 200)!.json();
  assert.equal(saved.revision, 3);
  assert.equal((await (await f.request(publicSettings)).json()).payeeName, saved.payeeName);
  assert.deepEqual(Buffer.from(await (await f.request(publicSettings + '/qr')).arrayBuffer()), png);
}

test('stale revision is rejected with settings_changed', t => concurrentSettings(t));

test('non-staff cannot change settings and instructors need service:edit', async t => {
  const f = await openBookingApp(t);
  assert.equal((await f.request(staffSettings, 'PUT', {}, { revision: 0, upiId: 'ruhmaya@upi' })).status, 401);
  for (const headers of [f.client, await f.signIn('instructor')]) {
    assert.equal((await f.request(staffSettings, 'PUT', headers, { revision: 0, upiId: 'ruhmaya@upi' })).status, 403);
    assert.equal((await f.blob(staffSettings + '/qr', 'PUT', png, 'image/png', headers)).status, 403);
  }
});

test('in-person booking is refused until an address is set', async t => {
  const f = await openBookingApp(t);
  await f.configurePayments();
  const input = { requestKey: 'in-person', serviceId: 'clarity-in-person', starts: [start + 90 * minute] };
  const { booking } = createBooking(f.store, {
    ...f.dependencies, paymentSettings: f.app.services.businessSettings,
    async catalogue(id) {
      const service = await f.dependencies.catalogue('clarity');
      if (id === input.serviceId && service) return { ...service, id, online: false };
    },
  });
  await assert.rejects(booking.create('alice', input), { status: 409, code: 'in_person_unavailable' });
  const address = 'RUHMAYA Studio\nPune, India';
  const updated = await f.request(staffSettings, 'PUT', f.owner, { revision: 2, inPersonAddress: address });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).inPersonAddress, address);
  const publicView = await (await f.request(publicSettings)).json();
  assert.equal(publicView.inPersonAvailable, true);
  assert.equal('inPersonAddress' in publicView, false);
  const { purchaseId } = await booking.create('alice', input);
  const detail = await booking.staff('staff', purchaseId);
  assert.equal(detail.format, 'in_person');
});

const mongoUri = process.env.RUHMAYA_BOOKING_TEST_MONGO;
test('MongoDB business settings atomically reject a stale revision and serve the stored QR', { skip: !mongoUri },
  t => concurrentSettings(t, mongoUri));
