import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatZonedInput, parseZonedInput } from '../src/modules/booking/timezone.ts';

test('formatZonedInput and parseZonedInput use the configured scheduling timezone instead of browser local time', () => {
  const istInstant = Date.parse('2027-01-04T05:00:00.000Z'); // 10:30 in Asia/Kolkata (+05:30)
  assert.equal(formatZonedInput(istInstant, 'Asia/Kolkata'), '2027-01-04T10:30');
  assert.equal(parseZonedInput('2027-01-04T10:30', 'Asia/Kolkata'), istInstant);

  // Eastern Standard Time (-05:00)
  const nyWinter = Date.parse('2027-01-04T15:30:00.000Z'); // 10:30 EST
  assert.equal(formatZonedInput(nyWinter, 'America/New_York'), '2027-01-04T10:30');
  assert.equal(parseZonedInput('2027-01-04T10:30', 'America/New_York'), nyWinter);

  // DST fall-back ambiguous wall time (2027-11-07 01:30 America/New_York happens twice: EDT -04:00 and EST -05:00)
  assert.equal(parseZonedInput('2027-11-07T01:30', 'America/New_York', 'start'), Date.parse('2027-11-07T05:30:00.000Z'));
  assert.equal(parseZonedInput('2027-11-07T01:30', 'America/New_York', 'end'), Date.parse('2027-11-07T06:30:00.000Z'));

  // DST spring-forward skipped wall time (2027-03-14 02:30 America/New_York does not exist)
  assert.ok(Number.isNaN(parseZonedInput('2027-03-14T02:30', 'America/New_York', 'start')));
});
