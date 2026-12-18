import type { SelectedSlot } from './SlotPicker.js';

export const bookingReturnParam = 'bookingReturn';
const storageKey = 'ruhmaya:booking-sign-in';

export function saveBookingHandoff(serviceId: string, slots: SelectedSlot[], signIn: (token: string) => string | undefined) {
  try {
    sessionStorage.removeItem(storageKey);
    if (!slots.length) return;
    const token = crypto.randomUUID();
    const href = signIn(token);
    if (!href) return;
    sessionStorage.setItem(storageKey, JSON.stringify({
      token, serviceId, slots: slots.map(({ start, end, zone }) => ({ start, end, zone })),
    }));
    return href;
  } catch {
    return undefined;
  }
}

export function takeBookingHandoff(token?: string, serviceId?: string): SelectedSlot[] | undefined {
  try {
    if (!token) {
      sessionStorage.removeItem(storageKey);
      return;
    }
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (draft?.token !== token) return;
    sessionStorage.removeItem(storageKey);
    if (draft.serviceId !== serviceId || !Array.isArray(draft.slots) || draft.slots.length > 4) return;
    return draft.slots.filter((slot: unknown): slot is SelectedSlot => {
      if (!slot || typeof slot !== 'object' || !('start' in slot) || !('end' in slot) || !('zone' in slot)) return false;
      if (typeof slot.start !== 'string' || typeof slot.end !== 'string' || typeof slot.zone !== 'string' ||
          !(Date.parse(slot.start) < Date.parse(slot.end))) return false;
      new Intl.DateTimeFormat('en', { timeZone: slot.zone });
      return true;
    });
  } catch {
    return undefined;
  }
}
