import { createHash, randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import { BookingError, minute } from './contracts.js';
import type { PaymentAttempt, ReceiptContentType } from './contracts.js';
import type { BookingData } from './store.js';

export const receiptTypes: readonly ReceiptContentType[] = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const maxSize = 5 * 1024 * 1024;
const hour = 60 * minute;
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function detectType(bytes: Buffer): ReceiptContentType {
  if (bytes.subarray(0, jpeg.length).equals(jpeg)) return 'image/jpeg';
  if (bytes.subarray(0, png.length).equals(png)) return 'image/png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  throw new BookingError(422, 'receipt_type_not_allowed');
}

export function checkReceipt(bytes: Buffer, declaredType: string) {
  if (bytes.length > maxSize) throw new BookingError(413, 'receipt_too_large');
  const contentType = detectType(bytes);
  if (declaredType !== contentType) throw new BookingError(422, 'receipt_type_not_allowed');
  return { contentType, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export async function storeReceipt(data: BookingData, attempt: PaymentAttempt, bytes: Buffer,
  file: ReturnType<typeof checkReceipt>, uploadedAt: number, utr?: string): Promise<NonNullable<PaymentAttempt['receipt']>> {
  const { purchaseId, attemptId } = attempt;
  const recent = await data.find('receiptUploads', { purchaseId, createdAt: { $gt: uploadedAt - hour } }, { limit: 10 });
  if (recent.length === 10) throw new BookingError(429, 'too_many_uploads');

  const fileId = randomUUID();
  await data.put('receipts', { _id: fileId, purchaseId, attemptId, ...file, data: new Binary(bytes), createdAt: uploadedAt });
  // Replacing a file must still count the previous upload for the rest of the hour.
  await data.put('receiptUploads', { _id: fileId, purchaseId, createdAt: uploadedAt, expiresAt: new Date(uploadedAt + hour) });
  if (attempt.receipt) {
    if (!data.remove) throw new BookingError(503, 'receipt_storage_unavailable');
    await data.remove('receipts', attempt.receipt.fileId);
  }
  return { fileId, uploadedAt, ...file, ...(utr === undefined ? {} : { utr }) };
}
