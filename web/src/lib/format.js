// Number and time formatting, ported from Vita's format.js and extended to the rules in
// docs/02_ДИЗАЙН.md §6: USDC under 1 has exactly 4 decimals, from 1 up it has 2; prices
// are $151.69; token amounts up to 4 decimals; multipliers 7; percentages carry a sign and
// a real minus sign. Times are always US Eastern, with Kyiv time offered in a tooltip.

export const MINUS = '−';
const EMPTY = '—'; // shown alone in a cell when there is no value

const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfTok = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

const bad = (x) => x == null || typeof x !== 'number' || !isFinite(x);

/** Rounds to `dp` decimals. mode: 'near' (default), 'down' (toward zero), 'up' (away from zero). */
function round(a, dp, mode) {
  const k = 10 ** dp;
  const v = a * k;
  const r = mode === 'down' ? Math.floor(v + 1e-9) : mode === 'up' ? Math.ceil(v - 1e-9) : Math.round(v);
  return r / k;
}

/** USDC amount. Use mode 'down' for what the user receives and 'up' for what the user pays. */
export function usdc(x, mode = 'near') {
  if (bad(x)) return EMPTY;
  const a = Math.abs(x);
  let s;
  if (round(a, 4, mode) === 0) s = '0.00';
  else if (round(a, 4, mode) < 1) s = round(a, 4, mode).toFixed(4);
  else s = nf2.format(round(a, 2, mode));
  return (x < 0 && s !== '0.00' ? MINUS : '') + s;
}

/** USDC with an explicit + or − sign. */
export function signedUsdc(x, mode) {
  if (bad(x)) return EMPTY;
  return (x >= 0 ? '+' : MINUS) + usdc(Math.abs(x), mode);
}

/** Share price and other per-unit USDC values that need 4 decimals at any size. */
export function usdc4(x) {
  if (bad(x)) return EMPTY;
  return (x < 0 ? MINUS : '') + Math.abs(x).toFixed(4);
}

/** Price of a share or token: $151.69 */
export function price(x) {
  if (bad(x)) return EMPTY;
  return (x < 0 ? MINUS : '') + '$' + nf2.format(Math.abs(x));
}

/** Strike as the market lists it: $165, $162.5 */
export function strike(x) {
  if (bad(x)) return EMPTY;
  return '$' + (Number.isInteger(x) ? String(x) : String(+x.toFixed(2)));
}

/** xStock amount, up to 4 decimals: 0.05, 0.4120 */
export function tokens(x) {
  if (bad(x)) return EMPTY;
  return (x < 0 ? MINUS : '') + nfTok.format(Math.abs(x));
}

/** Token multiplier: 1.0028201 */
export function multiplier(x) {
  if (bad(x)) return EMPTY;
  return x.toFixed(7);
}

/** Percentage from a percent number (1.2 means 1.2%). */
export function pct(x, dp = 1) {
  if (bad(x)) return EMPTY;
  return (x >= 0 ? '+' : MINUS) + Math.abs(x).toFixed(dp) + '%';
}

/** Percentage without a sign, for shares of a limit: 42% */
export function share(x, dp = 0) {
  if (bad(x)) return EMPTY;
  return x.toFixed(dp) + '%';
}

/** Base58 address shortened as 7xKq…3fAd */
export function short(a, n = 4) {
  if (!a) return '';
  const s = String(a);
  return s.length <= n * 2 + 1 ? s : `${s.slice(0, n)}…${s.slice(-n)}`;
}

/** Time left: 2d 4h, 2h 14m, 38m, 45s */
export function left(sec) {
  if (bad(sec) || sec <= 0) return '0m';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${Math.floor(sec)}s`;
}

const tz = (zone, fallback) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone;
  } catch {
    return fallback;
  }
};
const KYIV = tz('Europe/Kyiv', 'Europe/Kiev');
const NY = 'America/New_York';

const fDate = new Intl.DateTimeFormat('en-GB', { timeZone: NY, weekday: 'short', day: 'numeric', month: 'short' });
const fTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', minute: '2-digit' });
const fKyiv = new Intl.DateTimeFormat('en-GB', { timeZone: KYIV, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fUtc = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit' });
const fFull = new Intl.DateTimeFormat('en-GB', { timeZone: NY, day: 'numeric', month: 'short', year: 'numeric' });

const d = (ts) => new Date(ts * 1000);
/** Fri 5 Dec */
export const dateET = (ts) => (bad(ts) ? EMPTY : fDate.format(d(ts)).replace(',', ''));
/** 3:00 PM ET */
export const timeET = (ts) => (bad(ts) ? EMPTY : `${fTime.format(d(ts))} ET`);
/** 22:00 Kyiv */
export const timeKyiv = (ts) => (bad(ts) ? EMPTY : `${fKyiv.format(d(ts))} Kyiv`);
/** 21:14 UTC */
export const timeUTC = (ts) => (bad(ts) ? EMPTY : `${fUtc.format(d(ts))} UTC`);
/** Fri 5 Dec, 4:00 PM ET */
export const dateTimeET = (ts) => (bad(ts) ? EMPTY : `${dateET(ts)}, ${timeET(ts)}`);
/** 5 Dec 2026 */
export const fullDate = (ts) => (bad(ts) ? EMPTY : fFull.format(d(ts)));
/** Same calendar day in New York. */
export const sameDayET = (a, b) => fDay.format(d(a)) === fDay.format(d(b));
/** Tooltip text: "3:00 PM ET, 22:00 Kyiv" */
export const etKyiv = (ts) => `${timeET(ts)}, ${timeKyiv(ts)}`;

/** Seconds ago as words. */
export function ago(sec) {
  if (bad(sec)) return EMPTY;
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Raw integer units (bigint or number) to a JS number. */
export function fromRaw(raw, decimals) {
  if (raw == null) return null;
  const b = typeof raw === 'bigint' ? raw : BigInt(Math.trunc(Number(raw)));
  const k = 10n ** BigInt(decimals);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const v = Number(a / k) + Number(a % k) / Number(k);
  return neg ? -v : v;
}

/** Lamports as a short SOL amount: at most 4 decimals, no trailing zeros; null stays null (not loaded is not zero). */
export function sol(lamports) {
  if (lamports == null) return null;
  const v = fromRaw(lamports, 9);
  if (v > 0 && v < 0.0001) return '<0.0001';
  return String(Number(v.toFixed(4)));
}

/** Decimal string or number to raw integer units, without float rounding. Returns null on bad input. */
export function toRaw(value, decimals) {
  const s = String(value ?? '').trim().replace(',', '.');
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return null;
  const [i, f = ''] = s.split('.');
  if (f.length > decimals) return null;
  return BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

/** Offset of the desk clock from this device, set from /api/session (seconds). */
let clockOffset = 0;
export const setClockOffset = (s) => {
  if (isFinite(s) && Math.abs(s) < 3600) clockOffset = s;
};
export const now = () => Math.floor(Date.now() / 1000) + clockOffset;

const fParts = new Intl.DateTimeFormat('en-US', { timeZone: NY, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const etParts = (ts) => Object.fromEntries(fParts.formatToParts(d(ts)).map((p) => [p.type, Number(p.value)]));
/** Unix time of hour:minute New York time on the New York calendar day of `ts` (DST aware). */
export function etTs(ts, hour, minute = 0) {
  const p = etParts(ts);
  const guess = Date.UTC(p.year, p.month - 1, p.day, hour, minute) / 1000;
  for (const off of [4, 5]) {
    const t = guess + off * 3600;
    const q = etParts(t);
    if (q.day === p.day && q.hour === hour && q.minute === minute) return t;
  }
  return guess + 5 * 3600;
}

/** Volatility 0.9 -> "90%". */
export const volPct = (x) => (bad(x) ? EMPTY : `${Math.round(x * 100)}%`);

/**
 * Vita counts xStocks in token units (raw / 1e8). Wallets multiply by the issuer's dividend
 * multiplier, so the two differ once the multiplier is not 1. Returns the muted note, or ''.
 */
export function multNote(raw, mult, symbol) {
  if (raw == null || bad(mult) || Math.abs(mult - 1) < 1e-9) return '';
  const shown = fromRaw(raw, 8) * mult;
  return `Your wallet shows ${tokens(shown)} ${symbol}. It applies the issuer's dividend multiplier (×${mult.toFixed(4)}); Perqon counts token units.`;
}
