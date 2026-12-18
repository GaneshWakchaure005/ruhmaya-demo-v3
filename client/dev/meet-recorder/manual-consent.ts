import type { Eligibility } from '../../src/modules/recording/eligibility.ts';

export function setupManualConsent(endpoint: string) {
  const panel = document.querySelector<HTMLFieldSetElement>('#manual-consent');
  if (!panel) return;
  const session = panel.querySelector<HTMLElement>('#consent-session')!;
  const error = panel.querySelector<HTMLElement>('#consent-error')!;
  const roles = ['client', 'instructor'] as const;
  let current: Eligibility | undefined;

  for (const role of roles) {
    const button = panel.querySelector<HTMLButtonElement>('#confirm-' + role)!;
    button.addEventListener('click', async () => {
      const view = current;
      if (!view || view[role].status !== 'pending' || panel.disabled) return;
      panel.disabled = true;
      error.textContent = '';
      try {
        const response = await fetch(endpoint + '/' + role, {
          method: 'PUT', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(7000),
          headers: { 'Content-Type': 'application/json', 'X-Recording-Consent-Session': view.sessionId },
          body: JSON.stringify({ consent: true })
        });
        if (!response.ok) throw new Error();
        // Only the recorder's normal fresh eligibility poll may start capture.
      } catch {
        if (current?.sessionId === view.sessionId) error.textContent = 'Could not confirm this decision. Check the current session status.';
      } finally { panel.disabled = false; }
    });
  }
  return {
    show(view: Eligibility) {
      current = view;
      session.textContent = 'Test session ' + view.sessionId + ' · Client ' + view.client.status + ' · Instructor ' + view.instructor.status;
      for (const role of roles) panel.querySelector<HTMLButtonElement>('#confirm-' + role)!.hidden = view[role].status !== 'pending';
      panel.hidden = roles.every(role => view[role].status !== 'pending');
    },
    clear() {
      current = undefined;
      panel.hidden = true;
      error.textContent = '';
    }
  };
}
