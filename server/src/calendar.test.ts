import { test } from 'node:test';
import assert from 'node:assert/strict';
import { etOffset, upcomingExpiries, sessionAt } from './calendar.ts';

const utc = (s: string) => Date.parse(s);

test('ET offset follows US DST', () => {
  assert.equal(etOffset(utc('2026-07-01T12:00:00Z')), -4);
  assert.equal(etOffset(utc('2026-11-13T12:00:00Z')), -5);
  assert.equal(etOffset(utc('2026-11-01T05:59:00Z')), -4); // before 2:00 EDT on 1 Nov
  assert.equal(etOffset(utc('2026-11-01T06:00:00Z')), -5);
  assert.equal(etOffset(utc('2026-03-08T07:00:00Z')), -4);
});

test('expiries: trading days at 3:00 PM ET, Thanksgiving skipped, early close at noon', () => {
  const ex = upcomingExpiries(utc('2026-11-23T14:00:00Z'), 6, 0);
  const keys = ex.map((e) => e.key);
  assert.ok(!keys.includes('2026-11-26'), 'no Thanksgiving expiry');
  assert.ok(!keys.includes('2026-11-28') && !keys.includes('2026-11-29'), 'no weekend expiry');
  const mon = ex.find((e) => e.key === '2026-11-23')!;
  assert.equal(mon.ts, utc('2026-11-23T20:00:00Z') / 1000); // 15:00 EST
  const fri = ex.find((e) => e.key === '2026-11-27')!;
  assert.equal(fri.earlyClose, true);
  assert.equal(fri.ts, utc('2026-11-27T17:00:00Z') / 1000); // 12:00 EST
});

test('expiries respect the minimum lead time', () => {
  const ex = upcomingExpiries(utc('2026-11-16T19:50:00Z'), 2, 15 * 60); // 2:50 PM ET Monday
  assert.equal(ex[0].key, '2026-11-17');
});

test('sessions', () => {
  assert.equal(sessionAt(utc('2026-11-16T15:00:00Z')).session, 'open'); // 10:00 ET Mon
  assert.equal(sessionAt(utc('2026-11-16T22:00:00Z')).session, 'extended'); // 17:00 ET
  assert.equal(sessionAt(utc('2026-11-14T15:00:00Z')).session, 'closed'); // Saturday
  assert.equal(sessionAt(utc('2026-11-26T15:00:00Z')).session, 'closed'); // Thanksgiving
  assert.equal(sessionAt(utc('2026-11-27T18:30:00Z')).session, 'extended'); // after 1:00 PM early close
});

/* ---------------- added: epoch ends, holidays, DST cross-check ---------------- */
import { epochEndOfWeek, nextEpochEnd, expiriesUntil, dayInfo } from './calendar.ts';
const s = (iso: string) => Date.parse(iso) / 1000;

test('ET offset matches Intl America/New_York every 6 hours through 2026-2027', () => {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });
  for (let t = utc('2026-01-01T00:00:00Z'); t < utc('2028-01-01T00:00:00Z'); t += 6 * 3600_000) {
    const name = fmt.formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName')!.value; // GMT-4 / GMT-5
    assert.equal(etOffset(t), Number(name.replace('GMT', '')), new Date(t).toISOString());
  }
});

test('epoch end: Friday 4:00 PM ET, or the last trading day of the week', () => {
  assert.equal(epochEndOfWeek(utc('2026-12-02T22:49:00Z')), s('2026-12-04T21:00:00Z')); // Fri, EST
  assert.equal(epochEndOfWeek(utc('2026-11-24T15:00:00Z')), s('2026-11-27T21:00:00Z')); // Thanksgiving week: Fri 27 is an early-close trading day
  assert.equal(epochEndOfWeek(utc('2026-12-22T15:00:00Z')), s('2026-12-24T21:00:00Z')); // Christmas Fri 25 closed -> Thu 24
  assert.equal(epochEndOfWeek(utc('2026-12-29T15:00:00Z')), s('2026-12-31T21:00:00Z')); // New Year Fri 1 Jan 2027 closed -> Thu 31 Dec
  assert.equal(epochEndOfWeek(utc('2027-03-23T15:00:00Z')), s('2027-03-25T20:00:00Z')); // Good Friday 2027 -> Thu, EDT
  assert.equal(epochEndOfWeek(utc('2026-06-16T15:00:00Z')), s('2026-06-18T20:00:00Z')); // Juneteenth Fri 19 Jun 2026
  assert.equal(epochEndOfWeek(utc('2026-06-30T15:00:00Z')), s('2026-07-02T20:00:00Z')); // Independence Day observed Fri 3 Jul 2026
  assert.equal(epochEndOfWeek(utc('2026-12-06T15:00:00Z')), s('2026-12-04T21:00:00Z')); // Sunday belongs to the week that ended
});

test('next epoch end for the roll lies in (now + 1h, now + 14d]', () => {
  const roll = utc('2026-12-04T21:05:00Z'); // Fri 4:05 PM ET
  const next = nextEpochEnd(roll + 3600_000 + 1000);
  assert.equal(next, s('2026-12-11T21:00:00Z'));
  assert.ok(next > roll / 1000 + 3600 && next <= roll / 1000 + 14 * 86400);
  assert.equal(nextEpochEnd(utc('2026-12-04T20:00:00Z')), s('2026-12-04T21:00:00Z')); // before the bell: this Friday
  assert.equal(nextEpochEnd(utc('2026-12-05T12:00:00Z')), s('2026-12-11T21:00:00Z')); // Saturday: next week
  assert.equal(nextEpochEnd(utc('2026-12-24T21:30:00Z')), s('2026-12-31T21:00:00Z')); // after a Thursday roll in Christmas week
});

test('expiries until the epoch end skip holidays and use noon on early-close days', () => {
  const wk = expiriesUntil(utc('2026-12-02T22:49:00Z'), s('2026-12-04T21:00:00Z'), 900);
  assert.deepEqual(wk.map((e) => e.key), ['2026-12-03', '2026-12-04']);
  assert.equal(wk[0].ts, s('2026-12-03T20:00:00Z'));
  const xmas = expiriesUntil(utc('2026-12-21T14:00:00Z'), s('2026-12-24T21:00:00Z'), 900);
  assert.deepEqual(xmas.map((e) => e.key), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  assert.equal(xmas[3].ts, s('2026-12-24T17:00:00Z')); // 12:00 EST on the early close
  assert.equal(xmas[3].earlyClose, true);
});

test('day info flags holidays and weekends', () => {
  const tg = dayInfo(utc('2026-11-26T15:00:00Z'));
  assert.equal(tg.holiday, true);
  assert.equal(tg.trading, false);
  assert.equal(tg.expiryTs, null);
  const sat = dayInfo(utc('2026-12-05T15:00:00Z'));
  assert.equal(sat.weekend, true);
  assert.equal(sat.holiday, false);
  const thu = dayInfo(utc('2026-12-03T15:00:00Z'));
  assert.equal(thu.expiryTs, s('2026-12-03T20:00:00Z'));
  assert.equal(thu.windowEndTs, s('2026-12-03T21:00:00Z'));
});
