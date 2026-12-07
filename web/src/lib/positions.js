// Option positions from the user's point of view (ported from Vita's positions.js to the
// Solana Position account): names, the status pill, which actions are open, and what
// exercise needs.
import { fromRaw, usdc, tokens, strike as fmtStrike, left, timeET, sameDayET, now } from './format.js';

export const sym = (p, market) => market?.symbol || `${String(p.mint).slice(0, 4)}…`;

/** Strike per share: strike_per_token / multiplier at open. */
export function strikePerShare(p) {
  const m = p.multiplier > 0 ? p.multiplier : 1;
  return fromRaw(p.strikePerToken, 6) / m;
}

export const sizeTokens = (p) => fromRaw(p.sizeRaw, 8);
export const strikeTotal = (p) => fromRaw(p.strikeUsdc, 6);

/** "NVDAx $165 Call" */
export function title(p, market) {
  return `${sym(p, market)} ${fmtStrike(Math.round(strikePerShare(p) * 100) / 100)} ${p.isCall ? 'Call' : 'Put'}`;
}

/** "sold" or "bought": the user sold when the pool is the holder. */
export const verb = (p) => (p.userHolds ? 'bought' : 'sold');

/** End of the exercise window, or Infinity while the issuer pause keeps it open. */
export function windowEnd(p, cfg) {
  const win = cfg?.exerciseWindowS ?? 3600;
  const grace = cfg?.pauseGraceS ?? 86400;
  const base = p.expiryTs + win;
  if (p.pauseSeen && !p.resumeTs) return Infinity;
  if (p.pauseSeen && p.resumeTs) return Math.max(base, p.resumeTs + grace);
  return base;
}

/** What the user receives when the position settles after exercise. */
export function proceeds(p, market) {
  const userGetsTokens = p.userHolds ? p.isCall : !p.isCall;
  return userGetsTokens ? `${tokens(sizeTokens(p))} ${sym(p, market)}` : `${usdc(strikeTotal(p), 'down')} USDC`;
}

/** Status pill: { label, sub, tone } */
export function status(p, cfg, market) {
  const t = now();
  if (p.state === 0) {
    const we = windowEnd(p, cfg);
    if (t >= p.expiryTs && we === Infinity) return { label: 'Paused by issuer', sub: 'window extended', tone: 'warn' };
    if (t >= p.expiryTs && t <= we) return { label: 'Exercise window', sub: `${left(we - t)} left`, tone: 'warn' };
    if (t > we) return { label: 'Expired', sub: 'collect pending', tone: '' };
    if (sameDayET(t, p.expiryTs)) return { label: 'Expiring today', sub: timeET(p.expiryTs), tone: 'warn' };
    return { label: 'Open', sub: null, tone: '' };
  }
  if (p.state === 1) return { label: 'Exercised', sub: `${proceeds(p, market)} to collect`, tone: 'pos' };
  if (p.state === 2) return { label: 'Settled', sub: null, tone: '' };
  if (p.state === 3) return { label: 'Expired', sub: null, tone: '' };
  if (p.state === 4) return { label: 'Closed', sub: null, tone: '' };
  return { label: p.stateName, sub: null, tone: '' };
}

/** Actions the connected user can take now: close, exercise, collect, settle. */
export function actions(p, cfg) {
  const t = now();
  const out = [];
  if (p.state === 0) {
    const cutoff = p.expiryTs - (cfg?.closeCutoffS ?? 900);
    const we = windowEnd(p, cfg);
    if (t < cutoff) out.push('close');
    if (p.userHolds && t >= p.expiryTs && t <= we) out.push('exercise');
    if (t > we) out.push('collect');
  }
  if (p.state === 1) out.push('settle');
  return out;
}

/** Open or waiting for settlement. */
export const isLive = (p) => p.state === 0 || p.state === 1;

/** Positions that need the user today: expiring today, in the window, or ready to collect/settle. */
export function needsAction(list, cfg) {
  const t = now();
  return list.filter((p) => {
    if (p.state === 1) return true;
    if (p.state !== 0) return false;
    if (t >= p.expiryTs) return true;
    return sameDayET(t, p.expiryTs) && p.userHolds;
  });
}

/** In-the-money percent from the xStock price per token (positive = in the money for a holder). */
export function itmPct(p, tokenPrice) {
  if (!tokenPrice) return null;
  const k = fromRaw(p.strikePerToken, 6);
  return p.isCall ? (tokenPrice / k - 1) * 100 : (k / tokenPrice - 1) * 100;
}

/** What exercising costs the holder: "pay 7.75 USDC, receive 0.05 NVDAx". */
export function exerciseTerms(p, market) {
  const s = sym(p, market);
  return p.isCall
    ? `pay ${usdc(strikeTotal(p), 'up')} USDC, receive ${tokens(sizeTokens(p))} ${s}`
    : `deliver ${tokens(sizeTokens(p))} ${s}, receive ${usdc(strikeTotal(p), 'down')} USDC`;
}
