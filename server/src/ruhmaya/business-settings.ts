import { randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import { z } from 'zod';
import { BookingError } from '../booking/contracts.js';
import { detectType } from '../booking/receipts.js';
import type { Access, Principal } from './access.js';
import { missing, Problem, text } from './http.js';
import type { RecordBase, Records } from './records.js';

export const qrLimit = 2 * 1024 * 1024;
export const paymentQrUrl = '/api/ruhmaya/payment-settings/qr';

export type BusinessSettings = {
  upiId?: string;
  payeeName?: string;
  qrFileId?: string;
  inPersonAddress?: string;
  revision: number;
};

type SettingsRecord = RecordBase & BusinessSettings & {
  qrContentType?: 'image/png' | 'image/jpeg';
  qrData?: Uint8Array | Binary;
};

const edit = z.strictObject({
  revision: z.number().int().nonnegative(),
  upiId: z.string().regex(/^[\w.\-]{2,}@[a-zA-Z]{2,}$/, 'Enter a valid UPI ID.').optional(),
  payeeName: text(100).optional(),
  inPersonAddress: text(500).optional(),
});
const key = 'business';

function view({ revision, upiId, payeeName, qrFileId, inPersonAddress }: BusinessSettings) {
  return { revision, upiId, payeeName, qrFileId, inPersonAddress };
}

export class BusinessSettingsStore {
  private readonly settings;

  constructor(records: Records, private readonly access: Access) {
    this.settings = records.table<SettingsRecord>('settings');
  }

  async initialize() {
    if (!await this.settings.get(key)) {
      await this.settings.insert({ _id: key, createdAt: Date.now(), revision: 0 });
    }
  }

  async businessSettings(): Promise<BusinessSettings> {
    const settings = await this.settings.get(key);
    if (!settings) throw missing();
    return view(settings);
  }

  async publicSettings() {
    const { upiId, payeeName, qrFileId, inPersonAddress } = await this.businessSettings();
    const inPersonAvailable = Boolean(inPersonAddress);
    if (!upiId || !payeeName || !qrFileId) return { available: false, inPersonAvailable };
    return { available: true, upiId, payeeName, qrUrl: paymentQrUrl, inPersonAvailable };
  }

  async staffSettings(principal: Principal) {
    await this.access.require(principal, 'service:edit');
    return this.staffView(await this.businessSettings());
  }

  async update(principal: Principal, input: unknown) {
    await this.access.require(principal, 'service:edit');
    const { revision, ...changes } = edit.parse(input);
    const updated = await this.settings.update(key, { ...changes, revision: revision + 1 }, { revision });
    if (!updated) throw new Problem(409, 'settings_changed', 'Settings have changed. Reload them and try again.');
    return this.staffView(updated);
  }

  async replaceQr(principal: Principal, bytes: Uint8Array) {
    await this.access.require(principal, 'service:edit');
    if (bytes.length > qrLimit) throw new Problem(413, 'qr_too_large', 'The QR image must be 2 MB or smaller.');
    const qrContentType = this.qrType(bytes);
    if (qrContentType !== 'image/png' && qrContentType !== 'image/jpeg') {
      throw new Problem(422, 'qr_type_not_allowed', 'Upload a PNG or JPEG image.');
    }
    const qrFileId = randomUUID();
    for (;;) {
      const { revision } = await this.businessSettings();
      const updated = await this.settings.update(key, {
        qrFileId, qrData: bytes, qrContentType, revision: revision + 1,
      }, { revision });
      if (updated) return this.staffView(updated);
    }
  }

  private qrType(bytes: Uint8Array) {
    try {
      return detectType(Buffer.from(bytes));
    } catch (error) {
      if (!(error instanceof BookingError) || error.code !== 'receipt_type_not_allowed') throw error;
    }
  }

  async readQr(version?: string) {
    const record = await this.settings.get(key);
    if (!record?.qrFileId || !record.qrData || !record.qrContentType) throw missing();
    if (version !== undefined && version !== record.qrFileId) throw missing();
    return {
      bytes: Buffer.from(record.qrData instanceof Binary ? record.qrData.value() : record.qrData),
      contentType: record.qrContentType,
    };
  }

  private staffView(settings: BusinessSettings) {
    return { ...view(settings), qrUrl: settings.qrFileId ? paymentQrUrl : undefined };
  }
}
