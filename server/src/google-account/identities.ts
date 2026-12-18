import type { Db } from 'mongodb';
import { googleUserId } from '../meet/google-meet.js';

export type Participant = { role: 'client' | 'instructor'; principalId: string };
type Mapping = Participant & { _id: string; googleUserId: string; verifiedAt: Date; version: number };

export const identityMappings = (db: Db) => db.collection<Mapping>('ruhmaya_google_identities');

export async function readVerifiedParticipants(db: Db, clientId: string, instructorId: string) {
  const rows = await identityMappings(db).find({
    _id: { $in: ['client:' + clientId, 'instructor:' + instructorId] }
  }).toArray();
  function verifiedId(role: Participant['role'], principalId: string) {
    const row = rows.find(entry => entry._id === role + ':' + principalId);
    if (row?.role !== role || row.principalId !== principalId || row.version !== 1 ||
        !(row.verifiedAt instanceof Date) || !Number.isFinite(row.verifiedAt.getTime())) return;
    return googleUserId.safeParse(row.googleUserId).data;
  }
  const client = verifiedId('client', clientId);
  const instructor = verifiedId('instructor', instructorId);
  if (client && instructor && client !== instructor) return { client, instructor };
}
