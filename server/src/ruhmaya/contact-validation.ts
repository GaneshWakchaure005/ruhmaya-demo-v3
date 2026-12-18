export function validContact(value: string, maxLength: number) {
  if (value.length > maxLength) return false;
  if (/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(value)) return true;
  const number = value.replace(/[\p{Zs}()[\]-]/gu, '');
  return /^(?:\+?91|0)?[6-9]\d{9}$/.test(number) || /^\+\d{8,15}$/.test(number);
}
