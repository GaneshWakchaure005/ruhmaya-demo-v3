import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer as httpServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { disposableMongo } from './recording-database.mjs';
import { mkdtemp, readdir, rm, stat, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { build, createServer as viteServer } from 'vite';
import { createMongoBookingStore } from '../../../server/src/booking/store.ts';
import { configureRuhmaya } from '../../../server/test/fixtures/ruhmaya-deployment.mjs';
import { createRuhmayaApp } from '../../../server/src/ruhmaya/app.ts';
import { openRecordingStorage } from '../../../server/src/recordings/storage.ts';
import { hashStaffPassword } from '../../../server/src/ruhmaya/staff.ts';
import { installSyntheticMedia, inspectDownload } from './recorder-media.mjs';

const consentPath = '/api/owner/recording-consent/test';
const password = 'isolated browser fixture password';
let browser, mongo;
before(async () => { mongo = await disposableMongo(true); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await mongo?.close(); });

async function recorder(t, env = {}, booked = false, workspace = false) {
  const dir = await mkdtemp(join(tmpdir(), '.ruhmaya-recorder-files-'));
  const db = mongo.client.db('test_' + randomUUID());
  const appDb = booked ? mongo.client.db(db.databaseName + '_app') : undefined;
  const meet = { active: true, attendees: ['client', 'instructor'], delayMs: 0, unavailable: false };
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    if (url.hostname === '127.0.0.1') return originalFetch(input, options);
    assert.equal(url.hostname, 'meet.googleapis.com');
    if (url.pathname === '/v2/spaces/aaa-bbbb-ccc') {
      return Response.json({ name: 'spaces/test', activeConference: meet.active ? { conferenceRecord: 'conferenceRecords/test' } : undefined });
    }
    assert.equal(url.pathname, '/v2/conferenceRecords/test/participants');
    assert.equal(url.searchParams.get('filter'), 'latest_end_time IS NULL');
    if (meet.unavailable) return new Response(null, { status: 503 });
    if (meet.delayMs) await delay(meet.delayMs);
    return Response.json({ participants: meet.attendees.map(id => ({
      name: 'conferenceRecords/test/participants/' + id, signedinUser: { user: 'users/' + id }
    })) });
  });

  const backend = httpServer();
  let vite, app, context;
  const errors = [];
  t.after(async () => {
    await context?.close();
    await vite?.close();
    if (backend.listening) await new Promise(resolve => backend.close(resolve));
    await app?.close();
    await db.dropDatabase();
    await appDb?.dropDatabase();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const target = 'http://127.0.0.1:' + backend.address().port;
  const configFile = fileURLToPath(new URL('../../vite.config.ts', import.meta.url));
  let origin = target, applicationDirectory;
  if (workspace) {
    applicationDirectory = await mkdtemp(join(tmpdir(), 'ruhmaya-recorder-ui-'));
    t.after(() => rm(applicationDirectory, { recursive: true, force: true }));
    await build({ configFile, mode: 'ruhmaya', logLevel: 'error', build: { outDir: applicationDirectory } });
  } else {
    vite = await viteServer({ configFile, logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, proxy: { '/api': target } } });
    await vite.listen();
    origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  }
  const clientId = randomUUID(), sessionId = randomUUID();
  const bookingPath = '/api/owner/recording-consent/sessions/' + sessionId;
  const passwordHash = await hashStaffPassword(password);
  const actor = booked ? 'instructor' : 'owner';
  const purchaseId = randomUUID();
  let booking;
  if (booked) {
    const store = await createMongoBookingStore(appDb);
    await store.put('purchases', { _id: purchaseId, sessionIds: [sessionId], attemptIds: [], attention: [], expiresAt: Date.now() + 86400000,
      buyer: { clientId, ownerId: 'client:' + clientId, email: 'client@example.test' },
      service: { id: 'fixture', name: 'Booked Meet appointment', online: true, sessionCount: 1, currency: 'INR', amountMinor: 1000 } });
    await store.put('sessions', { _id: sessionId, purchaseId, clientId, revision: 1, status: 'confirmed',
      start: Date.now(), end: Date.now() + 3600000, zone: 'UTC',
      calendar: { event: 'ready', meet: 'ready', joinUrl: 'https://meet.google.com/aaa-bbbb-ccc' } });
    booking = { ...(await configureRuhmaya({})).booking, store };
  }
  app = await createRuhmayaApp({ booking, applicationDirectory, clients: { browser: { signInPath: '/client/sign-in' }, actions: ['booking:read'], async authenticate(req) {
    if (booked && req.get('Authorization') === 'Fixture client') return { kind: 'client', id: clientId };
  } }, env: {
    ...(booked && { MONGODB_URI: mongo.uri, MONGODB_DATABASE: appDb.databaseName }),
    RUHMAYA_RECORDING_DIR: dir, RUHMAYA_RECORDING_MONGODB_URI: mongo.uri, RUHMAYA_RECORDING_MONGODB_DATABASE: db.databaseName, ...env,
    NODE_ENV: workspace ? 'production' : 'development', BRAINER_MODE: workspace ? 'production' : 'memory', RUHMAYA_ORIGIN: origin,
    RUHMAYA_STAFF_ACCOUNTS: JSON.stringify(['owner', 'instructor'].map(id => ({ id, username: id, role: id, passwordHash }))),
    RUHMAYA_MEET_CLIENT_ID: 'fixture', RUHMAYA_MEET_CLIENT_SECRET: 'fixture', RUHMAYA_MEET_REFRESH_TOKEN: 'fixture',
    ...(booked ? {
      // Even a legacy map matching the live roster cannot authorize a booked recording.
      RUHMAYA_MEET_GOOGLE_USER_IDS: JSON.stringify({ clients: { [clientId]: 'users/client' }, instructors: { instructor: 'users/instructor' } })
    } : {
      RUHMAYA_MEET_TEST_LINK: 'https://meet.google.com/aaa-bbbb-ccc',
      RUHMAYA_MEET_TEST_CLIENT_GOOGLE_USER_ID: 'users/client', RUHMAYA_MEET_TEST_INSTRUCTOR_GOOGLE_USER_ID: 'users/instructor'
    })
  } });
  if (booked) {
    await app.services.access.registerClient(clientId);
    await app.services.access.assign({ kind: 'staff', role: 'owner', id: 'owner' }, clientId, 'instructor');
  }
  backend.on('request', app.app);
  context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(installSyntheticMedia);
  const login = await context.request.post('/api/staff/session', { data: { username: actor, password }, headers: { Origin: origin } });
  assert.equal(login.status(), 200);
  if (workspace) {
    await page.goto('/staff');
    await page.getByRole('link', { name: 'View bookings' }).click();
    await page.getByRole('link', { name: 'Open booking ' + purchaseId }).click();
    assert.ok(await page.evaluate(() => ['display-capture', 'microphone'].every(feature => document.featurePolicy.allowsFeature(feature))));
    assert.equal(await page.getByRole('link', { name: 'Join Google Meet' }).getAttribute('href'), 'https://meet.google.com/aaa-bbbb-ccc');
  } else await page.goto('/dev/meet-recorder/' + (booked ? '?session=' + sessionId : ''));
  const control = name => workspace ? '[data-recorder="' + name + '"]' : '#' + name;
  const status = (state, text) => page.locator(control('status') + '[data-state="' + state + '"]').filter({ hasText: text }).waitFor();
  await status('idle', 'Capture disabled');
  const consent = async (role, value) => {
    const path = booked ? (role === 'client' ? bookingPath.replace('/owner/', '/client/') : bookingPath) : consentPath + '/' + role;
    const result = await context.request.put(path, { data: { consent: value }, headers: { Origin: origin,
      ...(booked && role === 'client' && { Authorization: 'Fixture client' }) } });
    assert.equal(result.status(), 200);
  };
  const enable = () => page.getByRole('button', { name: 'Enable Capture' }).click();
  const start = async () => {
    await consent('instructor', true);
    await consent('client', true);
    await enable();
    await status('recording', 'Recording');
  };
  const stopped = async (state, reason, downloadable, storageState = 'saved') => {
    await status(state, reason);
    if (downloadable) await page.locator(control('storage-status') + '[data-state="' + storageState + '"]').waitFor();
    else {
      assert.deepEqual(await readdir(dir), []);
      assert.equal(await db.collection('ruhmaya_recordings').countDocuments(), 0);
    }
    assert.equal(await page.locator(control('download')).isVisible(), downloadable);
    assert.equal(await page.locator(control('start')).isEnabled(), true);
    assert.equal(await page.locator(control('stop')).isDisabled(), true);
    const states = await page.evaluate(() => {
      const { tracks, recorders, audioContexts } = window.captureFixture;
      return { sources: tracks.map(track => track.readyState),
        contexts: audioContexts.map(context => context.state),
        outputs: recorders.flatMap(rec => rec.stream.getTracks().map(track => track.readyState)),
        recorders: recorders.map(rec => rec.state) };
    });
    assert.ok(states.sources.length >= 3);
    assert.ok(states.contexts.length >= 1 && states.contexts.every(state => state === 'closed'));
    assert.ok([...states.sources, ...states.outputs].every(state => state === 'ended'));
    assert.ok(states.recorders.every(state => state === 'inactive'));
  };
  return { purchaseId, meet, page, status, consent, enable, start, stopped, db, appDb, dir, context, origin, backendOrigin: target, clientId, sessionId,
    access: app.services.access, async closeApp() { await app.close(); app = undefined; } };

}

async function verifyRecording(page) {
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download WebM' }).click();
  const download = await downloadEvent;
  assert.equal(await download.failure(), null);
  assert.match(download.suggestedFilename(), /\.webm$/);
  const sourcePath = await download.path();
  const bytes = await readFile(sourcePath);
  assert.equal(bytes.subarray(0, 4).toString('hex'), '1a45dfa3');
  const media = await page.evaluate(inspectDownload, bytes.toString('base64'));
  assert.deepEqual([media.width, media.height, media.colors], [1280, 720, ['blue', 'red']]);
  const href = await page.locator('#stored').getAttribute('href');
  const stored = await page.request.get(href);
  assert.equal(stored.status(), 200);
  assert.equal(stored.headers()['content-type'], 'video/mp4');
  const mp4 = await stored.body();
  assert.equal(mp4.toString('ascii', 4, 8), 'ftyp');
  const attachment = await page.request.get(await page.getByRole('link', { name: 'Download MP4' }).getAttribute('href'));
  assert.match(attachment.headers()['content-disposition'], /^attachment; filename="?[-a-f0-9_]+\.mp4"?$/);
  assert.deepEqual(await attachment.body(), mp4);
  assert.match(stored.headers()['cache-control'], /private, no-store/);
  assert.ok(media.duration > 0.5 && media.tab > 0.04 && media.mic > 0.04 && media.noise < 0.02, JSON.stringify(media));
  return { media, bytes, mp4, href, sourcePath };
}

test('either expected participant joining starts recording and leaving ends it across consecutive downloadable takes', async t => {
  const { meet, page, status, consent, enable, stopped } = await recorder(t);
  await consent('client', true);
  await consent('instructor', true);
  for (const [index, arriving] of ['client', 'instructor'].entries()) {
    meet.attendees = [arriving === 'client' ? 'instructor' : 'client'];
    await enable();
    await status('waiting', 'Waiting for the ' + arriving);
    assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), index);
    meet.attendees.push(arriving);
    await status('recording', 'Recording');
    meet.attendees.pop();
    await stopped('stopped', 'The ' + arriving + ' left', true);
    await verifyRecording(page);
    meet.attendees.push(arriving);
    await delay(2200);
    const counts = await page.evaluate(() => {
      const { displayGrants, micGrants, recorders } = window.captureFixture;
      return [displayGrants, micGrants, recorders.length];
    });
    assert.deepEqual(counts, Array(3).fill(index + 1));
  }
});

for (const reason of ['unexpected participant', 'consent withdrawal', 'Google roster failure', 'eligibility HTTP failure']) {
  test(reason + ' releases capture and discards the recording', async t => {
    const { meet, page, consent, start, stopped } = await recorder(t);
    await start();
    switch (reason) {
      case 'unexpected participant':
        meet.attendees.push('third');
        await stopped('discarded', 'unexpected participant', false);
        break;
      case 'consent withdrawal':
        await consent('client', false);
        await stopped('discarded', 'consent was withdrawn', false);
        break;
      case 'Google roster failure':
        meet.unavailable = true;
        await stopped('error', 'participant eligibility could not be verified', false);
        break;
      case 'eligibility HTTP failure':
        await page.route('**' + consentPath, route => route.fulfill({ status: 503, body: 'Unavailable' }));
        await stopped('error', 'Recording eligibility could not be verified', false);
        break;
    }
  });
}

test('meeting ending while waiting for consent releases all sources without creating a file', async t => {
  const { meet, page, status, enable, stopped } = await recorder(t);
  await enable();
  await status('waiting', 'recording consent');
  meet.attendees = ['instructor'];
  await status('waiting', 'The client is absent');
  meet.active = false;
  await stopped('stopped', 'Meet call ended', false);
  assert.equal(await page.locator('#storage-status').innerText(), 'Recording never started.');
  assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), 0);
});

for (const departure of ['client leaves', 'both leave and Meet ends']) {
  test('session-bound manual grants start one recording and save it when ' + departure, async t => {
    const { meet, page, db, dir, context, status, enable, stopped } = await recorder(t);
    await enable();
    await status('waiting', 'both participants’ recording consent');
    await page.getByRole('button', { name: 'Client explicitly agreed' }).click();
    await status('waiting', 'instructor’s recording consent');
    assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), 0);
    await page.getByRole('button', { name: 'Instructor explicitly agreed' }).click();
    await status('recording', 'Recording');
    assert.equal(await page.evaluate(() => window.captureFixture.recorders[0].state), 'recording');
    await delay(1100);
    meet.attendees = departure === 'client leaves' ? ['instructor'] : [];
    meet.active = meet.attendees.length > 0;
    await stopped('stopped', meet.active ? 'client left' : 'Meet call ended', true);
    const view = await (await context.request.get(consentPath)).json();
    assert.deepEqual([view.client.status, view.instructor.status, view.canRecord], ['granted', 'granted', false]);
    const { mp4, href } = await verifyRecording(page);
    const row = await db.collection('ruhmaya_recordings').findOne({ _id: href.split('/').at(-1) });
    assert.equal(row.sessionId, view.sessionId);
    assert.equal(row.storageStatus, 'saved');
    assert.equal(await db.collection('ruhmaya_recordings').countDocuments(), 1);
    assert.deepEqual(await readFile(join(dir, row.relativePath)), mp4);
  });
}

test('consent granted after arming starts one recorder and conference end finalizes its download', async t => {
  const { meet, page, status, enable, consent, stopped } = await recorder(t);
  await enable();
  await status('waiting', 'both participants’ recording consent');
  await consent('instructor', true);
  await status('waiting', 'client’s recording consent');
  assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), 0);
  await consent('client', true);
  await status('recording', 'Recording');
  meet.active = false;
  await stopped('stopped', 'Meet call ended', true);
  assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), 1);
  await verifyRecording(page);
});

test('Emergency Stop finalizes a decodable take and releases all sources', async t => {
  const { page, start, stopped } = await recorder(t);
  await start();
  await delay(1100);
  await page.getByRole('button', { name: 'Emergency Stop' }).click();
  await stopped('stopped', 'Recording stopped', true);
  await verifyRecording(page);
});

test('expired eligibility stops recording during a slow renewal and ignores its late positive result', async t => {
  const { meet, page, consent, enable, status, stopped } = await recorder(t);
  await consent('instructor', true);
  await consent('client', true);
  // Both requests finish inside their 5s timeout. The second response arrives
  // after the first snapshot's 8s lifetime (3.5s check + 2s poll gap + 3.5s check).
  meet.delayMs = 3500;
  await enable();
  await status('recording', 'Recording');
  await stopped('error', 'eligibility expired', false);
  await delay(1700);
  assert.equal(await page.evaluate(() => window.captureFixture.recorders.length), 1);
  await stopped('error', 'eligibility expired', false);
});

test('a disk-spooled take saves once with session metadata, private playback, and measured compression', async t => {
  const { page, start, stopped, dir, db, context, origin, backendOrigin } = await recorder(t);
  await start();
  await delay(30000);
  const spools = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('ruhmaya-recorder');
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names;
  });
  await page.locator('#stop').click();
  await stopped('stopped', 'Recording stopped', true);
  const { bytes, mp4, media, href, sourcePath } = await verifyRecording(page);
  assert.ok(spools.some(name => name.startsWith('take-')), JSON.stringify(spools));
  const id = href.split('/').at(-1);
  const collection = db.collection('ruhmaya_recordings');
  const row = await collection.findOne({ _id: id });
  const { sessionId } = await (await context.request.get(consentPath)).json();
  assert.equal(row.relativePath, sessionId + '_' + id + '.mp4');
  assert.equal(row.sessionId, sessionId);
  for (const field of ['clientId', 'instructorId', 'assignmentId']) assert.match(row[field], /^[a-f0-9-]{36}$/);
  assert.equal(row.mimeType, 'video/mp4');
  assert.equal(row.ownerId, 'owner');
  assert.equal(row.storageStatus, 'saved');
  assert.equal(row.retentionExpiry, null);
  assert.ok(Math.abs(row.endedAt - row.startedAt - row.durationMs) < 300);
  assert.deepEqual([row.conversionStatus, row.videoCodec, row.audioCodec, row.width, row.height], ['complete', 'h264', 'aac', 1280, 720]);
  assert.equal(row.sourceSize, bytes.length);
  assert.ok(mp4.length < bytes.length * 2.5, 'MP4 exceeds the expected size for the test video');
  assert.equal(row.sourceChecksum, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(row.size, mp4.length);
  assert.equal(row.checksum, createHash('sha256').update(mp4).digest('hex'));
  assert.deepEqual(await readdir(dir), [row.relativePath]);
  const path = join(dir, row.relativePath);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.deepEqual(await readFile(path), mp4);
  const { inspectWebM, inspectMp4 } = await import('../../../server/src/recordings/media.ts');
  const source = await inspectWebM(sourcePath);
  assert.ok(source.fps >= 12 && source.fps <= 16, JSON.stringify(source));
  assert.ok(source.audioBps > 51000 && source.audioBps < 77000, JSON.stringify(source));
  assert.ok(source.videoBps > 325000 && source.videoBps < 725000, JSON.stringify(source));
  const probe = await inspectMp4(path);
  assert.deepEqual([probe.width, probe.height], [1280, 720]);
  assert.ok(probe.fps >= 12 && probe.fps <= 16, JSON.stringify(probe));
  assert.ok(probe.audioBps > 85000 && probe.audioBps < 150000, JSON.stringify(probe));
  assert.ok(probe.videoBps > 10000 && probe.videoBps < 4000000, JSON.stringify(probe));
  assert.ok(Math.abs(probe.durationMs / 1000 - media.duration) < 0.3);
  const playback = await page.evaluate(inspectDownload, mp4.toString('base64'));
  assert.deepEqual([playback.width, playback.height, playback.colors], [1280, 720, ['blue', 'red']]);
  assert.ok(playback.tab > 0.04 && playback.mic > 0.04 && playback.noise < 0.02, JSON.stringify(playback));
  const bps = 8000 * mp4.length / probe.durationMs;
  t.diagnostic(JSON.stringify({ ...probe, bytes: mp4.length, aggregateBps: bps, projected45MinMB: bps * 2700 / 8000000 }));
  const headers = { Origin: origin, 'Content-Type': 'video/webm', 'X-Recording-Duration-Ms': String(row.durationMs) };
  const range = await context.request.get(href, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status(), 206);
  assert.deepEqual(await range.body(), mp4.subarray(0, 4));
  const replay = await context.request.put(href, { data: bytes, headers });
  assert.equal(replay.status(), 200);
  assert.equal(await collection.countDocuments(), 1);
  assert.deepEqual(await readdir(dir), [row.relativePath]);
  const stranger = await browser.newContext({ baseURL: origin });
  try {
    assert.equal((await stranger.request.get(href)).status(), 401);
    assert.equal((await stranger.request.put(new URL(href, backendOrigin).href, { data: bytes, headers })).status(), 401);
    assert.equal((await stranger.request.put(href, { data: Buffer.from('probe'), headers })).status(), 401);
  } finally { await stranger.close(); }
  assert.equal((await context.request.put(href, { data: Buffer.from('probe'), headers: { ...headers, Origin: 'https://elsewhere.invalid' } })).status(), 403);
  assert.ok([400,404].includes((await context.request.get(href.replace(id, '%2e%2e%2fprivate'))).status()));
  await page.reload();
  await page.waitForFunction(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('ruhmaya-recorder');
    for await (const _ of dir.entries()) return false;
    return true;
  });
});

test('failed and interrupted uploads leave no partial files and retry saves the same take', async t => {
  const { page, start, stopped, dir, db, context, origin, backendOrigin } = await recorder(t);
  let path;
  const pattern = '**/test/recordings/*';
  await page.route(pattern, route => {
    if (route.request().method() !== 'PUT') return route.continue();
    path = new URL(route.request().url()).pathname;
    return route.abort('connectionreset');
  });
  await start();
  await delay(1500);
  await page.locator('#stop').click();
  await stopped('stopped', 'Recording stopped', true, 'failed');
  const headers = { Origin: origin, 'Content-Type': 'video/webm', 'X-Recording-Duration-Ms': '1400' };
  const overDuration = await context.request.put(path, { data: Buffer.from('probe'), headers: { ...headers, 'X-Recording-Duration-Ms': '90000000' } });
  assert.equal(overDuration.status(), 413);
  let response = await context.request.put(path, { data: Buffer.from('damaged WebM'), headers });
  assert.equal(response.status(), 422);
  const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(document.querySelector('#download').href)).arrayBuffer())));
  response = await context.request.put(path, { data: Buffer.from(bytes).subarray(0, Math.floor(bytes.length * 0.63)), headers });
  assert.equal(response.status(), 422);
  // Abort an actual backend socket after the private partial has been written.
  const { request } = await import('node:http');
  const cookies = (await context.cookies()).map(c => c.name + '=' + c.value).join('; ');
  const req = request(new URL(path, backendOrigin), { method: 'PUT', headers: { ...headers, Cookie: cookies, 'Content-Length': 900000 } });
  req.on('error', () => {});
  try {
    req.write(Buffer.alloc(4000));
    await waitUntil(async () => (await readdir(dir)).some(name => name.endsWith('.part')));
  } finally { req.destroy(); }
  await waitUntil(async () => (await readdir(dir)).length === 0);
  assert.equal(await db.collection('ruhmaya_recordings').countDocuments(), 0);
  await page.unroute(pattern);
  await page.locator('#retry').click();
  await page.locator('#storage-status[data-state="saved"]').waitFor();
  await verifyRecording(page);
  assert.equal(await db.collection('ruhmaya_recordings').countDocuments(), 1);
});

async function waitUntil(check) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail('The storage operation did not reach its expected state');
}

for (const [name, config] of [
  ['total byte quota', { RUHMAYA_RECORDING_TOTAL_BYTES: '32' }],
  ['free disk reserve', { RUHMAYA_RECORDING_FREE_BYTES: '9000000000000000' }]
]) {
  test(name + ' rejects storage, retains the download and cleans the directory', async t => {
    const { page, start, stopped, dir, db } = await recorder(t, config);
    await start();
    await delay(1100);
    await page.locator('#stop').click();
    await stopped('stopped', 'Recording stopped', true, 'failed');
    assert.match(await page.locator('#storage-status').innerText(), /insufficient space/);
    assert.deepEqual(await readdir(dir), []);
    assert.equal(await db.collection('ruhmaya_recordings').countDocuments(), 0);
  });
}

test('invalid encoder output preserves an authenticated WebM and a restart can finish the pending conversion', async t => {
  // Simulate a process reporting success without producing a valid MP4.
  const { page, start, stopped, dir, db, closeApp } = await recorder(t, { RUHMAYA_RECORDING_FFMPEG: '/bin/true' });
  await start();
  await delay(1200);
  await page.locator('#stop').click();
  await stopped('stopped', 'Recording stopped', true, 'conversion-failed');
  const rows = db.collection('ruhmaya_recordings');
  const fallback = await rows.findOne({});
  assert.equal(fallback.conversionStatus, 'failed');
  assert.equal(fallback.mimeType, 'video/webm');
  assert.deepEqual(await readdir(dir), [fallback.relativePath]);
  const href = await page.locator('#stored').getAttribute('href');
  const response = await page.request.get(href);
  assert.equal(response.headers()['content-type'], 'video/webm');
  assert.equal(createHash('sha256').update(await response.body()).digest('hex'), fallback.sourceChecksum);
  assert.equal(await page.getByRole('link', { name: 'Download MP4' }).count(), 0);
  await closeApp();
  await rows.updateOne({ _id: fallback._id }, { $set: { retryAt: 0 } });
  const restarted = await openRecordingStorage({ RUHMAYA_RECORDING_DIR: dir, RUHMAYA_RECORDING_MONGODB_URI: mongo.uri,
    RUHMAYA_RECORDING_MONGODB_DATABASE: db.databaseName });
  try {
    await waitUntil(async () => (await rows.findOne({ _id: fallback._id })).conversionStatus === 'complete');
    const converted = await restarted.storage.read(fallback._id, fallback.ownerId);
    assert.equal(converted.mimeType, 'video/mp4');
    assert.equal(converted.sourceChecksum, fallback.checksum);
    assert.deepEqual(await readdir(dir), [converted.relativePath]);
  } finally { await restarted.close(); }
});

test('individual file limit stops capture before upload', async t => {
  const { start, stopped } = await recorder(t, { RUHMAYA_RECORDING_MAX_BYTES: '32' });
  await start();
  await stopped('error', 'file size limit', false);
});

test('duration limit stops, uploads, and stamps the configured retention date', async t => {
  const { start, stopped, db } = await recorder(t, { RUHMAYA_RECORDING_MAX_SECONDS: '2', RUHMAYA_RECORDING_RETENTION_DAYS: '3' });
  await start();
  await stopped('stopped', 'duration limit', true);
  const row = await db.collection('ruhmaya_recordings').findOne({});
  assert.equal(row.retentionExpiry - row.endedAt, 3 * 86400000);
});


test('booked recording requires both verified identities throughout capture and rechecks assignment on playback', async t => {
  const { page, start, stopped, consent, db, appDb, context, access, clientId, sessionId } = await recorder(t, {}, true);
  const identities = appDb.collection('ruhmaya_google_identities');
  const client = { _id: 'client:' + clientId, role: 'client', principalId: clientId, googleUserId: 'users/client', verifiedAt: new Date(), version: 1 };
  const instructor = { _id: 'instructor:instructor', role: 'instructor', principalId: 'instructor', googleUserId: 'users/instructor', verifiedAt: new Date(), version: 1 };
  const eligibility = async () => {
    const r = await context.request.get('/api/owner/recording-consent/sessions/' + sessionId);
    assert.equal(r.status(), 200);
    return (await r.json()).canRecord;
  };
  await consent('client', true);
  await consent('instructor', true);
  await identities.insertOne(instructor);
  assert.equal(await eligibility(), false);
  await identities.deleteOne({ _id: instructor._id });
  await identities.insertOne(client);
  assert.equal(await eligibility(), false);
  await identities.insertOne({ ...instructor, verifiedAt: null });
  assert.equal(await eligibility(), false);
  await identities.replaceOne({ _id: instructor._id }, { ...instructor, googleUserId: client.googleUserId });
  assert.equal(await eligibility(), false);
  await identities.replaceOne({ _id: instructor._id }, instructor);
  assert.equal(await eligibility(), true);
  await start();
  await identities.deleteOne({ _id: client._id });
  await stopped('error', 'participant eligibility could not be verified', false);

  await identities.insertOne(client);
  await start();
  await delay(1600);
  await page.locator('#stop').click();
  await stopped('stopped', 'Recording stopped', true);
  const { href } = await verifyRecording(page);
  const row = await db.collection('ruhmaya_recordings').findOne({});
  assert.equal(row.sessionId, sessionId);
  assert.equal(row.clientId, clientId);
  assert.equal(row.instructorId, 'instructor');
  assert.equal(row.manual, false);
  await access.assign({ kind: 'staff', role: 'owner', id: 'owner' }, clientId, 'new-instructor');
  assert.equal((await context.request.get(href)).status(), 403);
});


test('high-motion screen content stays playable and reports actual variable-bitrate consumption', async t => {
  const { page, start, stopped, dir, db } = await recorder(t);
  await page.evaluate(() => sessionStorage.setItem('stress-video', '1'));
  await start();
  await delay(8000);
  await page.locator('#stop').click();
  await stopped('stopped', 'Recording stopped', true);
  await verifyRecording(page);
  const row = await db.collection('ruhmaya_recordings').findOne({});
  const { inspectMp4 } = await import('../../../server/src/recordings/media.ts');
  const result = await inspectMp4(join(dir, row.relativePath));
  t.diagnostic(JSON.stringify({ scene: 'full-screen motion', ...result, bytes: row.size,
    projected45MinMB: row.size / result.durationMs * 2700 / 1000 }));
});

test('a guest detected by the final server check overrides an otherwise eligible manual stop', async t => {
  const { page, meet, start, stopped } = await recorder(t);
  await start();
  // The browser still holds its last eligible response.
  meet.attendees.push('third');
  await page.locator('#stop').click();
  await stopped('discarded', 'could not be verified', false);
});

test('assigned instructor captures from the staff appointment with each participant’s own consent', async t => {
  const { page, meet, origin, appDb, db, clientId, sessionId, purchaseId, enable, status, stopped } = await recorder(t, {}, true, true);
  await appDb.collection('ruhmaya_google_identities').insertMany([
    { role: 'client', principalId: clientId, googleUserId: 'users/client' },
    { role: 'instructor', principalId: 'instructor', googleUserId: 'users/instructor' }
  ].map(row => ({ ...row, _id: row.role + ':' + row.principalId, version: 1, verifiedAt: new Date() })));
  const client = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Authorization: 'Fixture client' } });
  t.after(() => client.close());
  const clientPage = await client.newPage();
  await clientPage.goto('/booking/result/' + purchaseId);
  await clientPage.getByRole('button', { name: 'Give my recording consent' }).click();
  await clientPage.getByRole('button', { name: 'Withdraw my consent' }).waitFor();
  assert.equal(await clientPage.getByRole('button', { name: 'Enable Capture' }).count(), 0);
  meet.attendees = ['instructor'];
  await enable();
  await status('waiting', 'consent');
  await page.getByRole('button', { name: 'Give my recording consent' }).click();
  await status('waiting', 'Waiting for the client');
  meet.attendees.push('client');
  await status('recording', 'Recording');
  await clientPage.getByRole('button', { name: 'Withdraw my consent' }).click();
  await stopped('discarded', 'consent was withdrawn', false);
  await clientPage.getByRole('button', { name: 'Give my recording consent' }).click();
  await clientPage.getByRole('button', { name: 'Withdraw my consent' }).waitFor();
  await enable();
  await status('recording', 'Recording');
  meet.attendees.pop();
  await stopped('stopped', 'client left', true);
  const saved = page.getByRole('link', { name: 'View saved recording' });
  const href = await saved.getAttribute('href');
  assert.ok(href.startsWith('/api/owner/recording-consent/sessions/' + sessionId + '/recorder/recordings/'));
  assert.equal((await page.request.get(href)).headers()['content-type'], 'video/mp4');
  assert.equal((await clientPage.request.get(href + '?download=1')).ok(), false);
  assert.equal((await db.collection('ruhmaya_recordings').findOne({sessionId})).manual, false);
});
