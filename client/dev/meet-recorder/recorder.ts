import { mountRecorder } from '../../src/modules/recording/recorder.ts';
import { setupManualConsent } from './manual-consent.ts';
import { bookedRecorderEndpoint } from '../../src/modules/recording/storage.ts';

export function setupRecorder() {
  const session = new URLSearchParams(window.location?.search).get('session');
  const manual = session === null;
  const endpoint = manual ? '/api/owner/recording-consent/test' : bookedRecorderEndpoint(session);
  return mountRecorder(endpoint, {
    start: document.querySelector<HTMLButtonElement>('#start')!,
    stop: document.querySelector<HTMLButtonElement>('#stop')!,
    download: document.querySelector<HTMLAnchorElement>('#download')!,
    status: document.querySelector<HTMLElement>('#status')!,
    storage: document.querySelector<HTMLElement>('#storage-status'),
    mp4: document.querySelector<HTMLAnchorElement>('#download-mp4'),
    saved: document.querySelector<HTMLAnchorElement>('#stored'),
    retry: document.querySelector<HTMLButtonElement>('#retry')
  }, { manualConsent: manual ? setupManualConsent(endpoint) : undefined, updateTitle: true });
}
