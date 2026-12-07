// Model IV per options market, two-sided, from the Phoenix perp (30 days of 1h candles, mark closes):
//  - ask (the pool sells): classic realized vol × 1.15, never below the market's floor (Vita config);
//  - bid (the pool buys):  bipower realized vol, no markup, never above the ask vol.
// Earn is the main flow and there the pool BUYS options. Buying at a marked-up vol would make the pool pay the vol
// premium it should collect. Bipower variation (Barndorff-Nielsen & Shephard) leaves out one-off jumps such as an
// earnings gap, which the pool is not paid for once they are in the past.
// Annualised by the number of bars actually returned, so it does not matter whether Phoenix emits bars on weekends.
// Without a realized-vol estimate from the last 2 hours there is no IV: the desk does not quote off the floor alone.
import { MARKETS, IV_RV_MULT, type MarketDef } from './config.ts';
import { candles, type Bar } from './phoenix.ts';
import { deskPrice, type SpreadCtx } from './pricing.ts';

const WINDOW_DAYS = 30;
const MIN_BARS = 100;
export const RV_MAX_AGE_S = 2 * 3600;

export function realizedVol(bars: Bar[]): { rv: number; bv: number; n: number; days: number } | null {
  const closes = bars.map((b) => (Number.isFinite(b.markClose) && (b.markClose as number) > 0 ? (b.markClose as number) : b.close)).filter((x) => Number.isFinite(x) && x > 0);
  if (closes.length < MIN_BARS) return null;
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  const mean = r.reduce((a, x) => a + x, 0) / r.length;
  const varS = r.reduce((a, x) => a + (x - mean) ** 2, 0) / (r.length - 1);
  let bp = 0;
  for (let i = 1; i < r.length; i++) bp += Math.abs(r[i]) * Math.abs(r[i - 1]);
  const bpVar = (Math.PI / 2) * (bp / (r.length - 1));
  const days = (bars[bars.length - 1].time - bars[0].time) / 86400;
  if (days <= 0) return null;
  const barsPerYear = (r.length * 365) / days;
  return { rv: Math.sqrt(varS * barsPerYear), bv: Math.sqrt(bpVar * barsPerYear), n: r.length, days };
}

/** Ask vol = max(classic × 1.15, floor); bid vol = bipower, capped at the ask vol. */
export function ivPair(rv: number, bv: number, floor: number | null) {
  const ask = Math.max(rv * IV_RV_MULT, floor ?? 0);
  return { ask, bid: Math.min(bv, ask) };
}

/** Desk price with the bid from the bid vol and the ask from the ask vol (pricing.ts spread on both). */
export function twoSided(S: number, K: number, years: number, ivAsk: number, ivBid: number, isCall: boolean, ctx: SpreadCtx) {
  const a = deskPrice(S, K, years, ivAsk, isCall, ctx);
  const b = deskPrice(S, K, years, ivBid, isCall, ctx);
  const mid = deskPrice(S, K, years, (ivAsk + ivBid) / 2, isCall, ctx);
  return { ...mid, bid: b.bid, ask: a.ask };
}

type VolState = { rv: number | null; bv: number | null; bars: number; days: number; computedAt: number; error: string };
const state = new Map<string, VolState>();

/** `iv` is the ask vol (kept under that name for the API), `ivBid` the vol the pool buys at. */
export type Iv = { iv: number; ivBid: number; source: string; rv: number | null; bv: number | null; floor: number | null; computedAt: number | null };
/** Why a market has no IV right now, or null when it has one. */
export function ivMissing(m: MarketDef, now = Math.floor(Date.now() / 1000)): string | null {
  const s = state.get(m.ticker);
  if (!s || s.rv === null) return `no realized vol for ${m.ticker} from Phoenix yet${s?.error ? ': ' + s.error : ''}`;
  if (now - s.computedAt > RV_MAX_AGE_S) return `realized vol for ${m.ticker} is older than 2 h${s.error ? ': ' + s.error : ''}`;
  return null;
}

/** Model IV for a market: max(realized vol × 1.15, floor). null without a fresh realized-vol estimate. */
export function ivFor(m: MarketDef, now = Math.floor(Date.now() / 1000)): Iv | null {
  if (ivMissing(m, now)) return null;
  const s = state.get(m.ticker)!;
  const rv = s.rv!;
  const bv = s.bv ?? rv;
  const fromRv = rv * IV_RV_MULT;
  const { ask, bid } = ivPair(rv, bv, m.ivFloor);
  const askSrc = m.ivFloor !== null && m.ivFloor >= fromRv ? `floor (${m.ivFloorSource}) above realized vol × ${IV_RV_MULT}`
    : `Phoenix ${m.ticker} 1h realized vol (${s.bars} bars, ${s.days.toFixed(1)} d) × ${IV_RV_MULT}`;
  const source = `sell: ${askSrc}; buy: bipower realized vol, no markup`;
  return { iv: ask, ivBid: bid, source, rv, bv, floor: m.ivFloor, computedAt: s.computedAt };
}

export async function refreshVol(m: MarketDef) {
  const to = Math.floor(Date.now() / 1000);
  const prev = state.get(m.ticker);
  try {
    const { bars, stale } = await candles(m.ticker, '1h', to - WINDOW_DAYS * 86400, to, 8);
    const final = bars.filter((b) => b.isFinal !== false);
    const r = realizedVol(final);
    if (!r) throw new Error(`only ${final.length} hourly bars`);
    // When Phoenix served stale candles (429/outage), keep the previous computedAt so the 2 h freshness gate (ivMissing)
    // still measures from the last real fetch and eventually trips, instead of masking an outage as fresh vol.
    const computedAt = stale && prev?.computedAt ? prev.computedAt : to;
    state.set(m.ticker, { rv: r.rv, bv: r.bv, bars: r.n, days: r.days, computedAt, error: stale ? 'phoenix served stale candles' : '' });
  } catch (e: any) {
    // keep the last good estimate if there is one; it is labeled with its time
    state.set(m.ticker, { rv: prev?.rv ?? null, bv: prev?.bv ?? null, bars: prev?.bars ?? 0, days: prev?.days ?? 0, computedAt: prev?.computedAt ?? 0, error: e.message });
  }
}

export function volState() {
  return Object.fromEntries(MARKETS.filter((m) => m.options).map((m) => [m.symbol, { ...(ivFor(m) ?? { iv: null, floor: m.ivFloor }), missing: ivMissing(m), lastError: state.get(m.ticker)?.error || null }]));
}

let started = false;
export function startVol() {
  if (started) return;
  started = true;
  const opts = MARKETS.filter((m) => m.options);
  // staggered so Phoenix sees one candle request at a time
  const cycle = async () => {
    for (const m of opts) {
      await refreshVol(m);
      await new Promise((r) => setTimeout(r, 5_000));
    }
  };
  cycle();
  setInterval(cycle, 30 * 60_000).unref();
}
