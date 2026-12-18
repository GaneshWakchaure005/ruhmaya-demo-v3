import { monitorEligibility } from './eligibility.ts';
import type { Eligibility, StopState } from './eligibility.ts';

import { RecordingSpool, cleanOldSpools } from './spool.ts';
import { recordingUrl, storageRequest } from './storage.ts';

function setting(key: string, fallback: number, maximum: number) {
  const value = Number(import.meta.env?.['VITE_RECORDING_' + key]);
  return Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : fallback;
}
const width = setting('WIDTH', 1280, 3840), height = setting('HEIGHT', 720, 2160);
const fps = setting('FPS', 15, 60);
const videoBitsPerSecond = setting('VIDEO_BPS', 500000, 10000000);
const audioBitsPerSecond = setting('AUDIO_BPS', 64000, 256000);
const videoLimits = { width: { max: width }, height: { max: height }, frameRate: { max: fps } };
async function selectCodec(fallback: string) {
  const vp9 = 'video/webm;codecs=vp9,opus';
  if (!MediaRecorder.isTypeSupported(vp9)) return fallback;
  const preference = import.meta.env?.VITE_RECORDING_CODEC;
  if (preference === 'vp9') return vp9;
  if (preference === 'vp8' || !navigator.mediaCapabilities) return fallback;
  try {
    const result = await navigator.mediaCapabilities.encodingInfo({ type: 'record',
      video: { contentType: 'video/webm;codecs=vp9', width, height, framerate: fps, bitrate: videoBitsPerSecond } });
    if (result.supported && result.smooth && (result.powerEfficient || navigator.hardwareConcurrency >= 4)) return vp9;
  } catch { /* Older MediaCapabilities implementations can omit recording queries. */ }
  return fallback;
}
const tabCaptureOptions = {
  video: { displaySurface: 'browser', ...videoLimits },
  audio: true,
  selfBrowserSurface: 'exclude',
  monitorTypeSurfaces: 'exclude',
  systemAudio: 'exclude',
  surfaceSwitching: 'exclude'
};

type CaptureEnd = { message: string; state: StopState };

type Capture = {
  tracks: MediaStreamTrack[];
  spool: RecordingSpool;
  ticket?: string;
  startedAt?: number;
  durationMs?: number;
  seal?: Promise<Error | undefined>;
  durationTimer?: ReturnType<typeof setTimeout>;
  context?: AudioContext;
  eligibility?: ReturnType<typeof monitorEligibility>;
  recorder?: MediaRecorder;
  end?: CaptureEnd;
};

export type RecorderControls = {
  start: HTMLButtonElement; stop: HTMLButtonElement; download: HTMLAnchorElement; status: HTMLElement;
  storage?: HTMLElement | null; saved?: HTMLAnchorElement | null; mp4?: HTMLAnchorElement | null; retry?: HTMLButtonElement | null;
};
export function mountRecorder(endpoint: string, controls: RecorderControls, options: {
  manualConsent?: { show(view: Eligibility): void; clear(): void };
  updateTitle?: boolean;
} = {}) {
  const { start, stop, download, status, storage, saved, mp4, retry } = controls;
  const { manualConsent } = options;
  const listeners = new AbortController();
  const events = { signal: listeners.signal };
  let disposed = false;
  const devices = navigator.mediaDevices;
  const supported = window.isSecureContext && typeof devices?.getDisplayMedia === 'function' && typeof devices.getUserMedia === 'function' &&
    typeof AudioContext !== 'undefined' && typeof MediaRecorder !== 'undefined';
  const mimeType = supported ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(type => MediaRecorder.isTypeSupported(type)) : undefined;

  let active: Capture | undefined;
  void cleanOldSpools().catch(() => {});
  let retained: Capture | undefined;
  let file: Blob | undefined;
  let uploading = false;
  function storageStatus(state: string, message: string) {
    if (storage) { storage.dataset.state = state; storage.textContent = message; }
  }
  let statusRequest: AbortController | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  function watchConversion(url: string) {
    if (disposed) return;
    const controller = statusRequest = new AbortController();
    if (saved) { saved.href = url; saved.hidden = false; }
    async function refresh() {
      try {
        const response = await fetch(url + '?status=1', { credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
        if (!response.ok) throw new Error();
        const { mimeType, conversionStatus } = await response.json();
        if (controller.signal.aborted) return;
        if (mimeType === 'video/mp4') {
          storageStatus('saved', 'MP4 saved to private recording storage.');
          if (mp4) { mp4.href = url + '?download=1'; mp4.hidden = false; }
          return;
        }
        if (conversionStatus === 'failed') storageStatus('conversion-failed', 'MP4 conversion failed. The private WebM is saved. The server will retry.');
        else if (conversionStatus === 'pending') storageStatus('converting', 'WebM saved privately. Preparing MP4…');
        else { storageStatus('saved', 'WebM saved to private recording storage.'); return; }
        statusTimer = setTimeout(refresh, conversionStatus === 'failed' ? 30000 : 2000);
      } catch {
        if (!controller.signal.aborted) {
          storageStatus('status-unavailable', 'Upload received. Could not check MP4 status.');
          statusTimer = setTimeout(refresh, 10000);
        }
      }
    }
    void refresh();
  }
  async function upload(capture: Capture) {
    if (!capture.ticket || !file || uploading) return;
    uploading = true;
    updateControls();
    if (retry) retry.hidden = true;
    storageStatus('uploading', 'Uploading to private recording storage…');
    try {
      await storageRequest(endpoint, capture.ticket, 'PUT', file, capture.durationMs);
      watchConversion(recordingUrl(endpoint, capture.ticket));
    } catch (e) {
      storageStatus('failed', (e instanceof Error ? e.message : 'Upload failed.') + ' Your download is available.');
      if (retry) retry.hidden = false;
    } finally {
      uploading = false;
      if (disposed) clearDownload();
      updateControls();
    }
  }
  retry?.addEventListener('click', () => { if (retained) void upload(retained); }, events);
  window.addEventListener('online', () => {
    if (retry && !retry.hidden && retained) void upload(retained);
  }, events);
  let downloadUrl: string | undefined;

  function show(message: string, state: StopState | 'idle' | 'waiting' | 'recording' | 'stopping' = 'idle') {
    if (status.textContent !== message) status.textContent = message;
    status.dataset.state = state;
    if (options.updateTitle) document.title = state === 'recording' ? '● Recording | Google Meet recorder' : 'Google Meet recorder';
  }

  function updateControls() {
    start.disabled = !mimeType || !!active || uploading;
    stop.disabled = !active || !!active.end;
  }

  function clearDownload() {
    statusRequest?.abort();
    clearTimeout(statusTimer);
    if (mp4) { mp4.hidden = true; mp4.removeAttribute('href'); }
    if (retry) retry.hidden = true;
    if (saved) { saved.hidden = true; saved.removeAttribute('href'); }
    if (retained) void retained.spool.dispose().catch(() => {});
    file = undefined;
    retained = undefined;
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = undefined;
    download.removeAttribute('href');
    download.hidden = true;
  }

  function release(capture: Capture) {
    manualConsent?.clear();
    clearTimeout(capture.durationTimer);
    capture.eligibility?.stop();
    for (const track of capture.tracks.splice(0)) track.stop();
    if (capture.context) {
      void capture.context.close().catch(() => {});
      capture.context = undefined;
    }
  }

  async function finish(capture: Capture, { message, state }: CaptureEnd) {
    if (active !== capture) return;
    release(capture);
    if (capture.recorder && state === 'stopped') {
      try {
        // A server-side discard takes precedence even if Stop preceded the first encoded frame.
        const sealError = await capture.seal;
        if (sealError) throw sealError;
        const video = await capture.spool.file(capture.recorder.mimeType || mimeType!);
        if (disposed) throw new Error('Recording controls closed.');
        if (!video.size) throw new Error('No video was captured.');
        if (capture.end && capture.end.state !== 'stopped') {
          const error = new Error(capture.end.message);
          if (capture.end.state === 'discarded') error.name = 'Ineligible';
          throw error;
        }
        file = video;
        retained = capture;
        downloadUrl = URL.createObjectURL(video);
        download.href = downloadUrl;
        download.download = `meet-recording-${new Date().toISOString().replaceAll(':', '-')}.webm`;
        download.hidden = false;
        message += ' WebM ready to download.';
        if (!capture.ticket) {
          storageStatus('failed', 'Private MongoDB recording storage is unavailable. Your download is available.');
        } else void upload(capture);
      } catch (e) {
        message = e instanceof Error ? e.message : 'Could not finish the recording.';
        state = e instanceof Error && e.name === 'Ineligible' ? 'discarded' : 'error';
      }
    } else if (capture.recorder) message += ' Recording discarded.';
    if (retained !== capture) {
      void capture.spool.dispose().catch(() => {});
      if (capture.ticket) void storageRequest(endpoint, capture.ticket, 'DELETE').catch(() => {});
      if (state === 'stopped' && !capture.recorder) {
        storageStatus('idle', 'Recording never started.');
      } else storageStatus('discarded', 'No recording saved.');
    }
    active = undefined;
    show(message, state);
    updateControls();
  }

  function stopCapture(capture: Capture, message: string, state: StopState = 'stopped') {
    if (active !== capture) return;
    if (capture.end) {
      if (capture.end.state === 'stopped' && state !== 'stopped') capture.end = { message, state };
      return;
    }
    capture.end = { message, state };
    if (capture.recorder && state === 'stopped') {
      capture.durationMs = Math.max(1, Math.round(performance.now() - capture.startedAt!));
      if (capture.ticket) capture.seal = storageRequest(endpoint, capture.ticket, 'POST').then(() => undefined, e => e as Error);
    }
    if (capture.eligibility && !capture.recorder) {
      finish(capture, capture.end);
      return;
    }
    try {
      if (capture.recorder && capture.recorder.state !== 'inactive') capture.recorder.stop();
    } catch {
      finish(capture, { message: 'The browser could not finish the WebM recording.', state: 'error' });
      return;
    }
    release(capture);
    if (capture.recorder) show('Finishing recording…', 'stopping');
    else show(message, state);
    updateControls();
  }

  function stopRequested(capture: Capture, message: string) {
    if (!capture.eligibility || capture.eligibility.checkExpiry()) stopCapture(capture, message);
  }

  function addSource(capture: Capture, stream: MediaStream, endedMessage: string) {
    const tracks = stream.getTracks();
    // A permission prompt can resolve after the capture has already stopped.
    if (capture.end || disposed) {
      for (const track of tracks) track.stop();
      throw new Error(capture.end?.message ?? 'Recording controls closed.');
    }
    capture.tracks.push(...tracks);
    for (const track of tracks) {
      track.addEventListener('ended', () => stopRequested(capture, endedMessage), { once: true });
    }
  }

  async function startCapture() {
    if (start.disabled || !mimeType) return;
    clearDownload();
    const capture: Capture = { tracks: [], spool: new RecordingSpool() };
    storageStatus('idle', '');
    active = capture;
    show('Choose the Google Meet tab and share its audio.');
    updateControls();

    try {
      const context = capture.context = new AudioContext();
      void context.resume().catch(() => {});
      const display = await devices.getDisplayMedia(tabCaptureOptions);
      addSource(capture, display, 'The browser ended Meet tab sharing.');
      const [video] = display.getVideoTracks();
      const [tabAudio] = display.getAudioTracks();
      if (video?.getSettings().displaySurface !== 'browser') throw new Error('Choose a browser tab in the picker.');
      await video.applyConstraints?.(videoLimits);
      const settings = video.getSettings();
      if ((settings.width ?? 0) > width || (settings.height ?? 0) > height || (settings.frameRate ?? 0) > fps + 0.1) {
        throw new Error('The browser could not apply the configured video limits.');
      }
      if (!tabAudio) throw new Error('Tab audio is required. Try again with tab audio enabled in the picker.');

      const codec = await selectCodec(mimeType);
      if (capture.end) throw new Error(capture.end.message);
      let micAudio: MediaStreamTrack | undefined;
      let waitingMessage = 'Capture enabled. Checking Meet consent and attendance.';

      function beginRecording() {
        if (!micAudio || capture.recorder || !capture.eligibility?.canRecord()) return;
        try {
          if ([video, tabAudio, micAudio].some(track => track.readyState !== 'live')) {
            throw new Error('The Meet tab and microphone must both be active.');
          }
          if (context.state !== 'running') throw new Error('The browser could not start audio mixing.');

          const grant = capture.eligibility.grant();
          capture.ticket = grant?.ticket;
          const mix = context.createMediaStreamDestination();
          capture.tracks.push(...mix.stream.getTracks());
          context.createMediaStreamSource(new MediaStream([tabAudio])).connect(mix);
          context.createMediaStreamSource(new MediaStream([micAudio])).connect(mix);
          const recorder = new MediaRecorder(new MediaStream([video, ...mix.stream.getAudioTracks()]), { mimeType: codec, videoBitsPerSecond, audioBitsPerSecond });
          recorder.addEventListener('dataavailable', event => {
            if (!capture.end) capture.eligibility?.checkExpiry();
            if (active === capture && (!capture.end || capture.end.state === 'stopped') && event.data.size) {
              capture.spool.append(event.data, grant?.maxBytes ?? 512 * 1024 ** 2,
                () => stopCapture(capture, 'Browser storage or recording file size limit reached.', 'error'));
            }
          });
          recorder.addEventListener('error', () => stopCapture(capture, 'The browser could not finish the WebM recording.', 'error'));
          recorder.addEventListener('stop', () => {
            if (!capture.end) capture.eligibility?.checkExpiry();
            void finish(capture, capture.end ?? { message: 'The recorder ended unexpectedly.', state: 'error' });
          });
          capture.startedAt = performance.now();
          recorder.start(1000);
          manualConsent?.clear();
          capture.durationTimer = setTimeout(() => stopRequested(capture, 'Recording duration limit reached.'), grant?.maxDuration ?? 7200000);
          capture.recorder = recorder;
          show('Recording', 'recording');
        } catch (error) {
          stopCapture(capture, error instanceof Error ? error.message : 'Recording could not start.', 'error');
        }
      }

      capture.eligibility = monitorEligibility(endpoint, {
        onWaiting(message, view) {
          manualConsent?.show(view);
          waitingMessage = message;
          if (micAudio) show(message, 'waiting');
        },
        onStop: (message, state) => stopCapture(capture, message, state),
        onEligible: beginRecording
      });
      show('Allow microphone access for the instructor’s audio.', 'waiting');
      const microphone = await devices.getUserMedia({ audio: { echoCancellation: true }, video: false });
      addSource(capture, microphone, 'The browser ended microphone access.');
      [micAudio] = microphone.getAudioTracks();
      if (!micAudio || [video, tabAudio, micAudio].some(track => track.readyState !== 'live')) {
        throw new Error('The Meet tab and microphone must both be active.');
      }
      beginRecording();
      if (!capture.recorder && !capture.end) show(waitingMessage, 'waiting');
    } catch (error) {
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      const message = denied ? 'Capture permission was denied or canceled.' : error instanceof Error ? error.message : 'Capture could not start.';
      finish(capture, capture.end ?? { message, state: 'error' });
    }
  }

  start.addEventListener('click', startCapture, events);
  stop.addEventListener('click', () => {
    if (!active) return;
    const message = active.recorder ? 'Recording stopped.' : active.eligibility ? 'Capture stopped.' : 'Capture canceled. Close any open permission prompt.';
    stopRequested(active, message);
  }, events);
  window.addEventListener('offline', () => {
    if (active) stopCapture(active, 'Eligibility could not be verified while offline.', 'error');
  }, events);
  document.addEventListener('freeze', () => {
    if (active) stopCapture(active, 'The browser suspended the recorder page.', 'error');
  }, events);
  document.addEventListener('visibilitychange', () => active?.eligibility?.checkExpiry(), events);
  window.addEventListener('focus', () => active?.eligibility?.checkExpiry(), events);
  window.addEventListener('pagehide', () => {
    if (active) stopCapture(active, 'Recording stopped when the page closed.', 'discarded');
    clearDownload();
  }, events);
  if (mimeType) show('Capture disabled.');
  else show('Use desktop Chrome on HTTPS or localhost with WebM recording support.', 'error');
  updateControls();
  return () => {
    disposed = true;
    listeners.abort();
    if (active) stopCapture(active, 'Recording controls closed.', 'discarded');
    if (!uploading) clearDownload();
  };
}
