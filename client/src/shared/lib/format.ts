export const message = (error: unknown) => error instanceof Error ? error.message : 'The request failed.';
export const money = (value?: number) => value === undefined ? '—' : new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: value > 0 && value < .01 ? 9 : 2
}).format(value);
export const number = (value?: number) => value === undefined ? '—' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);
export const timestamp = (value?: number) => value === undefined ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value);
export const titleCase = (value: string) => value.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
