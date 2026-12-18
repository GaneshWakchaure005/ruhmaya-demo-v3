import type { UsageRow } from '../../api/models.js';
import { number } from '../../../../shared/lib/format.js';

export const latency = (value?: number) => value === undefined ? '—' : number(value) + ' ms';
export const sum = (values: (number | undefined)[]) => values.some(value => value !== undefined)
  ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : undefined;
export function dailyActivity(rows: UsageRow[], days: number) {
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(Date.now() - (days - index - 1) * 86_400_000).toISOString().slice(0, 10);
    const matching = rows.filter(row => row.day === day);
    return { day, total: sum(matching.map(row => row.count)) ?? 0, errors: sum(matching.map(row => row.errors)) ?? 0 };
  });
}
