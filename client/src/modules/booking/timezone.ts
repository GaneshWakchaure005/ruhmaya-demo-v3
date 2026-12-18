function zonedWallClock(zone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.000Z`);
  };
}

export function formatZonedInput(ms: number, zone: string) {
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const part = (type: string) => fields.find(field => field.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

export function parseZonedInput(value: string, zone: string, edge: 'start' | 'end' = 'start') {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return NaN;
  const local = Date.parse(`${match[1]}T${match[2]}:${match[3] ?? '00'}.000Z`);
  if (!Number.isFinite(local)) return NaN;
  const wall = zonedWallClock(zone);
  const dayMs = 86_400_000;
  const matches = [local - dayMs, local, local + dayMs]
    .map(candidate => local - (wall(candidate) - candidate))
    .filter(candidate => wall(candidate) === local);
  if (!matches.length) return NaN;
  return edge === 'start' ? Math.min(...matches) : Math.max(...matches);
}
