import { randomUUID } from 'node:crypto';
import { missing, Problem } from '../ruhmaya/http.js';

type Decision = { status: string; withdrawnAt: number | null };
export type Snapshot = {
  conferenceId: string | null; canRecord: boolean; bothConnected: boolean | null;
  hasUnexpectedParticipant: boolean | null; client: Decision; instructor: Decision;
};
type Ticket = {
  owner: string; conference: string; clientWithdrawal: number | null; instructorWithdrawal: number | null;
  start: number; last: number; ended?: number; sealed?: number;
};
const rejected = () => new Problem(409, 'INELIGIBLE', 'The recording could not be verified for storage.');
export class RecordingTickets {
  private tickets = new Map<string, Ticket>();
  constructor(private duration: number, private now = Date.now) {}
  prune() {
    for (const [id, t] of this.tickets) {
      if (t.sealed ? this.now() - t.sealed > 3600000 : this.now() - t.last >= 8000) this.tickets.delete(id);
    }
  }
  get(id: string, owner: string) {
    this.prune();
    const t = this.tickets.get(id);
    if (!t || t.owner !== owner) throw missing();
    return t;
  }
  observe(id: string, owner: string, snapshot: Snapshot, since: number) {
    this.prune();
    if (id === 'new') {
      if (!snapshot.canRecord || !snapshot.conferenceId || this.now() - since >= 5000) return;
      if (this.tickets.size >= 256) throw new Problem(429, 'BUSY', 'Too many recording sessions.');
      id = randomUUID();
      this.tickets.set(id, { owner, start: since, last: since, conference: snapshot.conferenceId,
        clientWithdrawal: snapshot.client.withdrawnAt, instructorWithdrawal: snapshot.instructor.withdrawnAt });
    }
    const t = this.get(id, owner);
    if (t.sealed) throw rejected();
    if ((t.ended !== undefined && this.now() - t.ended >= 8000) || since < t.last || this.now() - since >= 5000 || this.now() - t.start > this.duration + 5000 ||
        snapshot.bothConnected === null || snapshot.hasUnexpectedParticipant !== false ||
        snapshot.client.status !== 'granted' || snapshot.instructor.status !== 'granted' ||
        t.clientWithdrawal !== snapshot.client.withdrawnAt || t.instructorWithdrawal !== snapshot.instructor.withdrawnAt ||
        (snapshot.conferenceId !== null && snapshot.conferenceId !== t.conference)) {
      this.tickets.delete(id);
      return;
    }
    if (!snapshot.canRecord) t.ended ??= this.now();
    t.last = since;
    return id;
  }
  seal(id: string, owner: string, snapshot: Snapshot, since: number) {
    const t = this.get(id, owner);
    if (t.sealed) return;
    if (!this.observe(id, owner, snapshot, since)) throw rejected();
    t.ended ??= since;
    t.sealed = this.now();
  }
  discard(id: string, owner: string) {
    if (this.tickets.get(id)?.owner === owner) this.tickets.delete(id);
  }
}
