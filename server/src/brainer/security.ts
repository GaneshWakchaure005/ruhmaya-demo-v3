import { createHash, timingSafeEqual } from 'node:crypto';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const scopedKey = (...values: (string | undefined)[]) => digest(JSON.stringify(values));
export const sameDigest = (left: string, right?: string) => {
  if (!right) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};
