import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { eligibilityMaxAgeMs, pollIntervalMs, requestTimeoutMs } from '../src/modules/recording/eligibility.ts';
import { setupRecorder } from '../dev/meet-recorder/recorder.ts';

const granted = { status: 'granted', grantedAt: 100, withdrawnAt: null };
const pending = { status: 'pending', grantedAt: null, withdrawnAt: null };
const eligible = {
  sessionId: 'development-session',
  conferenceId: 'conferenceRecords/development-meet',
  client: granted,
  instructor: granted,
  clientConnected: true,
  instructorConnected: true,
  bothConnected: true,
  hasUnexpectedParticipant: false,
  canRecord: true
};
const waiting = {
  ...eligible, client: pending, clientConnected: false, bothConnected: false, canRecord: false
};
const empty = { ...eligible, clientConnected: false, instructorConnected: false, bothConnected: false, canRecord: false };
const ended = { ...empty, conferenceId: null };
const unknown = {
  ...ended, clientConnected: null, instructorConnected: null, bothConnected: null, hasUnexpectedParticipant: null
};

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

function recorderPage(t, { pendingMicrophone = false, sessionId } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const controls = new Map(['#start', '#stop', '#status', '#download'].map(id => [id, Object.assign(new EventTarget(), {
    disabled: true, hidden: true, dataset: {}, removeAttribute(name) { delete this[name]; }
  })]));
  const document = Object.assign(new EventTarget(), { querySelector: id => controls.get(id) });
  const window = Object.assign(new EventTarget(), { isSecureContext: true,
    location: { search: sessionId ? '?session=' + encodeURIComponent(sessionId) : '' } });
  const tracks = [];
  const recorders = [];
  const requests = [];
  let displayPrompts = 0;
  let microphonePrompts = 0;
  let grantMicrophone;

  function track(kind) {
    const source = Object.assign(new EventTarget(), {
      kind, readyState: 'live',
      getSettings: () => ({ displaySurface: 'browser' }),
      stop() { this.readyState = 'ended'; },
      revoke() { this.stop(); this.dispatchEvent(new Event('ended')); }
    });
    tracks.push(source);
    return source;
  }

  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
    getVideoTracks() { return this.tracks.filter(track => track.kind === 'video'); }
  }

  class AudioContext {
    state = 'suspended';
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createMediaStreamDestination() { return { stream: new Stream([track('audio')]) }; }
    createMediaStreamSource() { return { connect() {} }; }
  }

  class Recorder extends EventTarget {
    static isTypeSupported(type) { return type.startsWith('video/webm'); }
    state = 'inactive';
    constructor(stream, { mimeType }) {
      super();
      this.stream = stream;
      this.mimeType = mimeType;
      recorders.push(this);
    }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        const event = Object.assign(new Event('dataavailable'), { data: new Blob(['sample WebM']) });
        this.dispatchEvent(event);
        this.dispatchEvent(new Event('stop'));
      });
    }
  }

  t.after(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await flush();
  });
  replaceGlobal(t, 'document', document);
  replaceGlobal(t, 'window', window);
  replaceGlobal(t, 'AudioContext', AudioContext);
  replaceGlobal(t, 'MediaStream', Stream);
  replaceGlobal(t, 'MediaRecorder', Recorder);
  replaceGlobal(t, 'navigator', { mediaDevices: {
    async getDisplayMedia() {
      displayPrompts++;
      return new Stream([track('video'), track('audio')]);
    },
    async getUserMedia() {
      microphonePrompts++;
      if (pendingMicrophone) await new Promise(resolve => { grantMicrophone = resolve; });
      return new Stream([track('audio')]);
    }
  } });
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise((resolve, reject) => {
    // Deliberately allow replies after abort to exercise the recorder's stale-response guards.
    requests.push({ url, options, reject, reply: (body, status = 200) => resolve(Response.json(body, { status })) });
  }));
  const unmount = setupRecorder();

  async function click(id) {
    const control = controls.get(id);
    assert.equal(control.disabled, false);
    control.dispatchEvent(new Event('click'));
    await flush();
  }

  async function tick(ms = pollIntervalMs) {
    t.mock.timers.tick(ms);
    await flush();
  }

  return {
    controls, document, window, tracks, recorders, requests, click, tick, unmount,
    get promptCount() { return [displayPrompts, microphonePrompts]; },
    grantMicrophone: () => grantMicrophone(),
    get status() { return controls.get('#status').textContent; },
    get download() { return controls.get('#download'); }
  };
}

async function reply(page, body, status) {
  page.requests.at(-1).reply(body, status);
  await flush();
}

function assertStopped(page, message, download, state = 'stopped') {
  assert.match(page.status, message);
  assert.equal(page.controls.get('#status').dataset.state, state);
  assert.equal(page.tracks.every(track => track.readyState === 'ended'), true);
  assert.equal(page.recorders.every(recorder => recorder.state === 'inactive'), true);
  assert.equal(page.download.hidden, !download);
  assert.equal(page.controls.get('#start').disabled, false);
  assert.equal(page.controls.get('#stop').disabled, true);
}

test('only explicit browser capture and fresh eligibility start recording, and returning eligibility needs a new picker grant', async t => {
  const page = recorderPage(t);
  assert.deepEqual(page.promptCount, [0, 0]);
  assert.equal(page.requests.length, 0);
  await page.click('#start');
  assert.deepEqual(page.promptCount, [1, 1]);
  const [request] = page.requests;
  assert.equal(request.url, '/api/owner/recording-consent/test');
  assert.equal(request.options.cache, 'no-store');
  assert.equal(request.options.credentials, 'same-origin');

  await reply(page, waiting);
  assert.match(page.status, /Waiting for the client’s recording consent/);
  assert.equal(page.controls.get('#status').dataset.state, 'waiting');
  assert.equal(page.recorders.length, 0);
  await page.tick();
  await reply(page, { ...waiting, client: granted });
  assert.match(page.status, /Waiting for the client to join with their configured Google account/);
  assert.equal(page.recorders.length, 0);
  await page.tick();
  await reply(page, eligible);
  assert.equal(page.status, 'Recording');
  assert.equal(page.recorders[0].stream.getVideoTracks().length, 1);
  assert.equal(page.recorders[0].stream.getAudioTracks().length, 1);
  await page.tick();
  await reply(page, eligible);
  assert.equal(page.recorders.length, 1);

  await page.tick();
  await reply(page, { ...eligible, clientConnected: false, bothConnected: false, canRecord: false });
  assertStopped(page, /client left.*WebM ready/, true);
  assert.match(page.download.download, /\.webm$/);
  assert.match(page.download.href, /^blob:/);
  const polls = page.requests.length;
  await page.tick(eligibilityMaxAgeMs * 2);
  assert.equal(page.requests.length, polls);
  assert.deepEqual(page.promptCount, [1, 1]);

  await page.click('#start');
  assert.deepEqual(page.promptCount, [2, 2]);
  await reply(page, eligible);
  assert.equal(page.recorders.length, 2);
  await page.click('#stop');
  assertStopped(page, /Recording stopped/, true);
});

for (const [name, body, status, message, state = 'error'] of [
  ['consent withdrawal', { ...ended, client: { ...granted, status: 'withdrawn', withdrawnAt: 400 } }, 200, /consent was withdrawn/, 'discarded'],
  ['withdrawal followed by a new grant between polls', { ...eligible, instructor: { ...granted, withdrawnAt: 350 } }, 200, /consent was withdrawn/, 'discarded'],
  ['unexpected participant', { ...eligible, hasUnexpectedParticipant: true, canRecord: false }, 200, /unexpected participant/, 'discarded'],
  ['unknown Meet roster', unknown, 200, /Meet participant eligibility/],
  ['server error', {}, 503, /eligibility could not be verified/],
  ['lost owner session', {}, 401, /Sign in as the development test owner/],
  ['malformed eligibility', { ...eligible, canRecord: 'true' }, 200, /eligibility could not be verified/],
  ['replacement backend test session', { ...eligible, sessionId: 'another-session' }, 200, /test session changed/],
  ['replacement Meet conference', { ...eligible, conferenceId: 'conferenceRecords/new-meet' }, 200, /Meet conference changed/, 'discarded']
]) {
  test(`${name} stops capture and discards the take`, async t => {
    const page = recorderPage(t);
    await page.click('#start');
    await reply(page, eligible);
    await page.tick();
    await reply(page, body, status);
    assertStopped(page, message, false, state);
  });
}

for (const [name, outcome, message] of [
  ['the instructor leaves', { ...eligible, instructorConnected: false, bothConnected: false, canRecord: false }, /instructor left/],
  ['the roster becomes empty', empty, /No one is connected/],
  ['the conference ends', ended, /Meet call ended/]
]) {
  test(`a WebM is available when ${name} during recording`, async t => {
    const page = recorderPage(t);
    await page.click('#start');
    await reply(page, eligible);
    await page.tick();
    await reply(page, outcome);
    assertStopped(page, message, true);
    assert.match(page.status, /WebM ready to download/);
  });
}

for (const [outcome, message] of [[empty, /No one is connected/], [ended, /Meet call ended/]]) {
  test(`waiting for consent releases capture on ${outcome.conferenceId ? 'an empty roster' : 'conference end'}`, async t => {
    const page = recorderPage(t);
    await page.click('#start');
    await reply(page, waiting);
    await page.tick();
    await reply(page, { ...outcome, client: pending });
    assertStopped(page, message, false);
    assert.equal(page.recorders.length, 0);
  });
}

test('enabling capture after the conference ended immediately releases it', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await reply(page, ended);
  assertStopped(page, /Join the configured Meet call/, false);
  assert.equal(page.recorders.length, 0);
});

test('a booked appointment waits for its Meet to open and requires a private storage ticket before starting', async t => {
  const page = recorderPage(t, { sessionId: eligible.sessionId });
  await page.click('#start');
  assert.equal(page.requests[0].url, '/api/owner/recording-consent/sessions/' + eligible.sessionId + '/recorder');
  await reply(page, ended);
  assert.match(page.status, /Waiting for the Meet call to start/);
  await page.tick();
  await reply(page, eligible);
  assertStopped(page, /storage could not authorize/, false, 'error');
  assert.equal(page.recorders.length, 0);
});

test('eligibility arriving during the microphone prompt starts recording once the microphone is granted', async t => {
  const page = recorderPage(t, { pendingMicrophone: true });
  await page.click('#start');
  await reply(page, eligible);
  assert.equal(page.recorders.length, 0);
  page.grantMicrophone();
  await flush();
  assert.equal(page.status, 'Recording');
});

test('a conference ending during the microphone prompt releases tab capture and any late microphone tracks', async t => {
  const page = recorderPage(t, { pendingMicrophone: true });
  await page.click('#start');
  await reply(page, waiting);
  await page.tick();
  await reply(page, ended);
  assertStopped(page, /Meet call ended/, false);
  page.grantMicrophone();
  await flush();
  assertStopped(page, /Meet call ended/, false);
  assert.equal(page.recorders.length, 0);
});

test('a recorder stop error still releases capture and surfaces an error', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await reply(page, eligible);
  page.recorders[0].stop = function () {
    this.state = 'inactive';
    throw new DOMException('Recorder is already inactive', 'InvalidStateError');
  };
  await page.click('#stop');
  assertStopped(page, /could not finish the WebM recording/, false, 'error');
});

test('an initial request timeout disarms capture and ignores a late success', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await page.tick(requestTimeoutMs);
  assertStopped(page, /eligibility check timed out/, false, 'error');
  assert.equal(page.requests[0].options.signal.aborted, true);
  await reply(page, eligible);
  assert.equal(page.recorders.length, 0);
});

test('an eligibility snapshot expires from request start even when another verification is pending', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  const firstCheckDuration = requestTimeoutMs - 500;
  await page.tick(firstCheckDuration);
  await reply(page, eligible);
  await page.tick();
  assert.equal(page.requests.length, 2);
  await page.tick(eligibilityMaxAgeMs - firstCheckDuration - pollIntervalMs);
  assertStopped(page, /eligibility expired/, false, 'error');
  assert.equal(page.requests[1].options.signal.aborted, true);
  await reply(page, eligible);
  assert.equal(page.recorders.length, 1);
});

test('a response after expiry cannot renew eligibility before a delayed timer callback', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await reply(page, eligible);
  await page.tick();
  t.mock.timers.setTime(eligibilityMaxAgeMs + 1);
  await reply(page, eligible);
  assertStopped(page, /eligibility expired/, false, 'error');
});

test('browser permission withdrawal stops capture and aborts a pending verification', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await reply(page, eligible);
  await page.tick();
  page.tracks[0].revoke();
  await flush();
  assertStopped(page, /browser ended Meet tab sharing/, true);
  assert.equal(page.requests[1].options.signal.aborted, true);
  await reply(page, eligible);
  assert.equal(page.recorders.length, 1);
});

test('emergency Stop while waiting releases capture and disregards a pending positive response', async t => {
  const page = recorderPage(t);
  await page.click('#start');
  await page.click('#stop');
  assertStopped(page, /Capture stopped/, false);
  await reply(page, eligible);
  assert.equal(page.recorders.length, 0);
});

test('emergency Stop during a permission prompt releases tracks granted after cancellation', async t => {
  const page = recorderPage(t, { pendingMicrophone: true });
  await page.click('#start');
  await page.click('#stop');
  assert.equal(page.tracks.every(track => track.readyState === 'ended'), true);
  page.grantMicrophone();
  await flush();
  assertStopped(page, /Capture stopped/, false);
  assert.equal(page.requests[0].options.signal.aborted, true);
});

test('unmounting releases capture and ignores a late microphone grant and eligibility response', async t => {
  const page = recorderPage(t, { pendingMicrophone: true });
  await page.click('#start');
  page.unmount();
  page.grantMicrophone();
  await reply(page, eligible);
  assert.equal(page.recorders.length, 0);
  assert.ok(page.tracks.every(track => track.readyState === 'ended'));
  const reads = page.requests.length;
  await page.tick();
  assert.equal(page.requests.length, reads);
  page.controls.get('#start').dispatchEvent(new Event('click'));
  assert.deepEqual(page.promptCount, [1, 1]);
});
