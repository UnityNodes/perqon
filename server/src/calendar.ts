// US equity calendar in ET: trading days, holidays, early closes, sessions, expiries.
// Expiry = 3:00 PM ET on trading days (12:00 PM ET on early-close days). Exercise window follows it.

const HOLIDAYS = new Set([
  // NYSE 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // NYSE 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);
const EARLY_CLOSE = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

function nthSunday(year: number, month: number, n: number) {
  const d = new Date(Date.UTC(year, month, 1));
  const first = (7 - d.getUTCDay()) % 7; // days to first Sunday
  return 1 + first + 7 * (n - 1);
}
/** ET offset from UTC in hours for a UTC instant (-4 in DST, -5 otherwise). */
export function etOffset(ms: number) {
  const y = new Date(ms).getUTCFullYear();
  const start = Date.UTC(y, 2, nthSunday(y, 2, 2), 7); // 2:00 EST = 07:00 UTC, 2nd Sunday March
  const end = Date.UTC(y, 10, nthSunday(y, 10, 1), 6); // 2:00 EDT = 06:00 UTC, 1st Sunday November
  return ms >= start && ms < end ? -4 : -5;
}
/** ET wall-clock parts for a UTC instant. */
export function etParts(ms: number) {
  const d = new Date(ms + etOffset(ms) * 3600_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (p: { y: number; m: number; d: number }) => `${p.y}-${pad(p.m)}-${pad(p.d)}`;

export function isTradingDay(key: string, wd: number) {
  return wd > 0 && wd < 6 && !HOLIDAYS.has(key);
}
/** UTC ms for an ET wall time on a given ET date. */
export function etToUtc(y: number, m: number, d: number, h: number, mi = 0) {
  const guess = Date.UTC(y, m - 1, d, h, mi) - etOffset(Date.UTC(y, m - 1, d, 12)) * 3600_000;
  return guess;
}

export type Session = 'open' | 'extended' | 'closed';
export function sessionAt(ms: number): { session: Session; label: string; closesAt?: number; opensAt?: number; earlyClose: boolean } {
  const p = etParts(ms);
  const key = dayKey(p);
  const early = EARLY_CLOSE.has(key);
  const mins = p.h * 60 + p.mi;
  const closeMin = early ? 13 * 60 : 16 * 60;
  if (isTradingDay(key, p.wd)) {
    if (mins >= 9 * 60 + 30 && mins < closeMin) return { session: 'open', label: 'Open', closesAt: etToUtc(p.y, p.m, p.d, early ? 13 : 16), earlyClose: early };
    if ((mins >= 4 * 60 && mins < 9 * 60 + 30) || (mins >= closeMin && mins < 20 * 60)) return { session: 'extended', label: 'Extended hours', earlyClose: early };
  }
  return { session: 'closed', label: 'Market closed', opensAt: nextOpen(ms), earlyClose: early };
}
export function nextOpen(ms: number) {
  for (let i = 0; i < 10; i++) {
    const p = etParts(ms + i * 86400_000);
    const key = dayKey(p);
    if (!isTradingDay(key, p.wd)) continue;
    const t = etToUtc(p.y, p.m, p.d, 9, 30);
    if (t > ms) return t;
  }
  return ms;
}

export type Expiry = { ts: number; key: string; label: string; earlyClose: boolean };
/** Next trading-day expiries still at least `minLeadS` away. */
export function upcomingExpiries(nowMs: number, count = 10, minLeadS = 15 * 60): Expiry[] {
  const out: Expiry[] = [];
  const W = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 0; out.length < count && i < 60; i++) {
    const p = etParts(nowMs + i * 86400_000);
    const key = dayKey(p);
    if (!isTradingDay(key, p.wd)) continue;
    const early = EARLY_CLOSE.has(key);
    const ts = etToUtc(p.y, p.m, p.d, early ? 12 : 15);
    if (ts - nowMs < minLeadS * 1000) continue;
    out.push({ ts: Math.floor(ts / 1000), key, label: `${W[p.wd]} ${p.d} ${M[p.m - 1]}`, earlyClose: early });
  }
  return out;
}

/* ---------------- added for Vita on Solana (pool epochs) ---------------- */

/** Years the holiday table above covers. Outside them every weekday counts as a trading day. */
export const CALENDAR_YEARS = [2026, 2027];

/** ET calendar date (y, m, d) shifted by `days`. Works on dates, so DST never skips or repeats a day. */
function addDays(p: { y: number; m: number; d: number }, days: number) {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

/** Expiry of a trading day: 3:00 PM ET, 12:00 PM ET on early-close days (same rule as upcomingExpiries). */
export function expiryTsOf(p: { y: number; m: number; d: number }) {
  const key = dayKey(p);
  return Math.floor(etToUtc(p.y, p.m, p.d, EARLY_CLOSE.has(key) ? 12 : 15) / 1000);
}

/** Epoch end of the ET week (Mon–Fri) containing `ms`: 4:00 PM ET on the week's last trading day.
 *  Returns null for a week with no trading day. */
export function epochEndOfWeek(ms: number): number | null {
  const p = etParts(ms);
  const monday = addDays(p, -((p.wd + 6) % 7));
  for (let i = 4; i >= 0; i--) {
    const d = addDays(monday, i);
    if (isTradingDay(dayKey(d), d.wd)) return Math.floor(etToUtc(d.y, d.m, d.d, 16) / 1000);
  }
  return null;
}

/** First epoch end strictly after `ms` (unix seconds). Used for the roll's next_epoch_end_ts. */
export function nextEpochEnd(ms: number): number {
  for (let w = 0; w < 4; w++) {
    const e = epochEndOfWeek(ms + w * 7 * 86400_000);
    if (e !== null && e * 1000 > ms) return e;
  }
  throw new Error('no trading day within 4 weeks');
}

/** Trading-day expiries from now (at least `minLeadS` away) up to and including `untilTs`. */
export function expiriesUntil(nowMs: number, untilTs: number, minLeadS = 15 * 60): Expiry[] {
  return upcomingExpiries(nowMs, 30, minLeadS).filter((e) => e.ts <= untilTs);
}

/** Today in ET: trading day, holiday, weekend, and today's expiry/window when it is a trading day. */
export function dayInfo(ms: number, windowS = 3600) {
  const p = etParts(ms);
  const key = dayKey(p);
  const trading = isTradingDay(key, p.wd);
  const expiry = trading ? expiryTsOf(p) : null;
  return {
    key, weekday: p.wd, trading, weekend: p.wd === 0 || p.wd === 6, holiday: p.wd > 0 && p.wd < 6 && HOLIDAYS.has(key),
    earlyClose: EARLY_CLOSE.has(key), expiryTs: expiry, windowEndTs: expiry !== null ? expiry + windowS : null,
    coveredByHolidayTable: CALENDAR_YEARS.includes(p.y),
  };
}
