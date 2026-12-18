import { z } from 'zod';
import type { Access, Principal } from './access.js';
import { missing, Problem, text } from './http.js';
import type { RecordBase, Records } from './records.js';

export const programmeId = z.enum(['clarity', 'self-discovery', 'progress']);
export type ProgrammeId = z.infer<typeof programmeId>;
export const offerId = z.enum([
  'clarity-online', 'clarity-in-person',
  'self-discovery-online', 'self-discovery-in-person',
  'progress-online', 'progress-in-person'
]);
export type OfferId = z.infer<typeof offerId>;
export type Format = 'online' | 'in_person';
export type Service = {
  id: OfferId;
  programme: ProgrammeId;
  format: Format;
  name: string;
  description: string | null;
  amountMinor: number;
  currency: 'INR';
  priceBasis: 'session' | 'programme' | null;
  durationMinutes: number | null;
  sessionCount: number | null;
  programmeWeeks: number | null;
  intakeRequired: boolean | null;
  schedulingEligible: boolean;
  pendingTerms: readonly string[];
};

const single = { currency: 'INR', priceBasis: 'session', durationMinutes: 45, sessionCount: 1, programmeWeeks: null,
  intakeRequired: true, schedulingEligible: true, pendingTerms: [] } as const;
const programme = { ...single, priceBasis: 'programme', sessionCount: 4, programmeWeeks: 4 } as const;

// Names, prices and descriptions are copied from the approved session offerings image.
const services: readonly Service[] = [
  { ...single, id: 'clarity-online', programme: 'clarity', format: 'online', name: 'Ruhmaya Clarity Session',
    description: 'One-on-One Session – 45 minutes (Online)', amountMinor: 99_900 },
  { ...single, id: 'clarity-in-person', programme: 'clarity', format: 'in_person', name: 'Ruhmaya Clarity Session',
    description: 'One-on-One Session – 45 minutes (In-Person)', amountMinor: 120_000 },
  { ...programme, id: 'self-discovery-online', programme: 'self-discovery', format: 'online', name: 'Ruhmaya Self Discovery Session',
    description: 'A complete 4-week program with 4 sessions of 45 minutes each.', amountMinor: 399_900 },
  { ...programme, id: 'self-discovery-in-person', programme: 'self-discovery', format: 'in_person', name: 'Ruhmaya Self Discovery Session',
    description: 'A complete 4-week program with 4 sessions of 45 minutes each.', amountMinor: 399_900 },
  { ...single, id: 'progress-online', programme: 'progress', format: 'online', name: 'Ruhmaya Progress Session',
    description: 'Ruhmaya Progress Session – 45 minutes (Online)', amountMinor: 119_900 },
  { ...single, id: 'progress-in-person', programme: 'progress', format: 'in_person', name: 'Ruhmaya Progress Session',
    description: 'Ruhmaya In-Person Progress Session – 45 minutes', amountMinor: 140_000 }
];

/** Resolve an offer id. Legacy service ids (the programme ids) mean the online offer. */
export function offerOf(id: string): OfferId | undefined {
  const legacy = programmeId.safeParse(id);
  if (legacy.success) return `${legacy.data}-online`;
  const offer = offerId.safeParse(id);
  return offer.success ? offer.data : undefined;
}

/** Programme of an offer or legacy service id. Intake forms belong to programmes. */
export function programmeOf(id: string): ProgrammeId | undefined {
  const offer = offerOf(id);
  return services.find(service => service.id === offer)?.programme;
}

const edits = z.strictObject({
  description: text(4000).nullable().optional(),
  amountMinor: z.number().int().positive().max(999_999_999).optional()
}).refine(data => data.description !== undefined || data.amountMinor !== undefined, { message: 'Supply a description or price.' });

interface ServiceSettings extends RecordBase {
  description: string | null;
  amountMinor: number;
  updatedAt?: number;
  updatedBy?: string;
}

export class Catalogue {
  private readonly settings;

  constructor(records: Records, private readonly access: Access) {
    this.settings = records.table<ServiceSettings>('services');
  }

  async initialize() {
    await Promise.all(services.map(({ id, amountMinor, description }) =>
      this.settings.insert({ _id: id, createdAt: Date.now(), description, amountMinor })));
    await Promise.all(programmeId.options.map(id => this.migrateLegacy(id)));
  }

  /** Carry an owner's edit of a legacy service to its online offer, unless that offer was already edited. Legacy rows stay. */
  private async migrateLegacy(id: ProgrammeId) {
    const legacy = await this.settings.get(id);
    if (!legacy?.updatedBy) return;
    const { description, amountMinor, updatedAt, updatedBy } = legacy;
    await this.settings.update(`${id}-online`, { description, amountMinor, updatedAt, updatedBy }, { updatedBy: undefined });
  }

  async list() {
    return Promise.all(services.map(({ id }) => this.get(id)));
  }

  /** Accepts offer ids and legacy service ids. */
  async get(id: string): Promise<Service> {
    const offer = offerOf(id);
    const service = services.find(service => service.id === offer);
    const settings = offer && await this.settings.get(offer);
    if (!service || !settings) throw missing();
    const { description, amountMinor } = settings;
    return { ...service, description, amountMinor };
  }

  async quote(id: string) {
    const { id: serviceId, amountMinor, currency, priceBasis, durationMinutes, sessionCount, programmeWeeks, intakeRequired, schedulingEligible } = await this.get(id);
    return { serviceId, amountMinor, currency, priceBasis, durationMinutes, sessionCount, programmeWeeks, intakeRequired, schedulingEligible };
  }

  async edit(principal: Principal, id: string, input: unknown) {
    const { actor } = await this.access.require(principal, 'service:edit');
    const offer = offerId.safeParse(id);
    if (!offer.success) {
      throw programmeId.safeParse(id).success ? new Problem(422, 'LEGACY_SERVICE', 'Edit the Online or In-Person offer instead.') : missing();
    }
    const changes = edits.parse(input);
    const settings = await this.settings.update(offer.data, { ...changes, updatedAt: Date.now(), updatedBy: actor.id });
    if (!settings) throw missing();
    return this.get(offer.data);
  }
}
