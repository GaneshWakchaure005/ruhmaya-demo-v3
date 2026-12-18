import { useCallback, useEffect, useRef, useState } from 'react';
import { mountRecorder } from '../recording/recorder.ts';
import { bookedConsentEndpoint, bookedRecorderEndpoint } from '../recording/storage.ts';
import { Action } from '../ruhmaya/ui.js';
import type { ApiRequest } from './contracts.js';
import { errorMessage, useCommand, useRead } from './support.js';
import { Banner, ReadFeedback } from './ui.js';

type Role = 'client' | 'instructor';
type Consent = { status: 'pending' | 'granted' | 'withdrawn' };
type ConsentView = { client: Consent; instructor: Consent; recorderAvailable: boolean };

export function AppointmentRecording({ sessionId, role, request }: { sessionId: string; role: Role; request: ApiRequest }) {
  const endpoint = bookedConsentEndpoint(sessionId, role === 'client' ? 'client' : 'owner');
  const load = useCallback((signal: AbortSignal) => request<ConsentView>(endpoint, { signal }), [request, endpoint]);
  const read = useRead(load);
  const command = useCommand();
  const [error, setError] = useState<unknown>();
  const decision = read.data?.[role].status;
  return <section className="booking-stack booking-recording" aria-label="Appointment recording">
    <h3>Appointment recording</h3>
    <ReadFeedback loading={!read.data && read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={read.refresh} label="recording consent"/>
    {decision && <>
      <p>Your recording consent is {decision}.</p>
      <div className="booking-actions"><Action tone="secondary" disabled={command.busy || read.loading} onClick={() => {
        setError(undefined);
        void command.run(async signal => {
          await request(endpoint, { method: 'PUT', body: { consent: decision !== 'granted' }, signal });
          if (!signal.aborted) read.refresh();
        }, setError);
      }}>{decision === 'granted' ? 'Withdraw my consent' : 'Give my recording consent'}</Action></div>
      <Banner error={error ? errorMessage(error) : undefined}/>
      {role === 'instructor' && (read.data?.recorderAvailable
        ? <CapturePanel key={sessionId} sessionId={sessionId}/>
        : <p role="status">Private recording is unavailable for this appointment.</p>)}
    </>}
  </section>;
}

function CapturePanel({ sessionId }: { sessionId: string }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = panel.current!;
    return mountRecorder(bookedRecorderEndpoint(sessionId), {
      start: root.querySelector<HTMLButtonElement>('[data-recorder="start"]')!,
      stop: root.querySelector<HTMLButtonElement>('[data-recorder="stop"]')!,
      download: root.querySelector<HTMLAnchorElement>('[data-recorder="download"]')!,
      status: root.querySelector<HTMLElement>('[data-recorder="status"]')!,
      storage: root.querySelector<HTMLElement>('[data-recorder="storage-status"]'),
      mp4: root.querySelector<HTMLAnchorElement>('[data-recorder="download-mp4"]'),
      saved: root.querySelector<HTMLAnchorElement>('[data-recorder="stored"]'),
      retry: root.querySelector<HTMLButtonElement>('[data-recorder="retry"]')
    });
  }, [sessionId]);
  return <div ref={panel} className="booking-stack booking-compact">
    <p>Join this appointment’s Meet. Select its tab, share tab audio, and allow microphone access. Keep this page open until the recording is saved.</p>
    <div className="booking-actions">
      <button type="button" className="rm-action" data-recorder="start" disabled>Enable Capture</button>
      <button type="button" className="rm-action rm-action--secondary" data-recorder="stop" disabled>Emergency Stop</button>
    </div>
    <p role="status" data-recorder="status"/>
    <p role="status" data-recorder="storage-status"/>
    <div className="booking-actions">
      <a className="booking-link" data-recorder="stored" target="_blank" rel="noreferrer" hidden>View saved recording</a>
      <a className="booking-link" data-recorder="download-mp4" hidden>Download MP4</a>
      <button type="button" className="rm-action rm-action--secondary" data-recorder="retry" hidden>Retry upload</button>
      <a className="booking-link" data-recorder="download" hidden>Download WebM</a>
    </div>
  </div>;
}
