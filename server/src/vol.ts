// Model IV per options market: realized vol of the Phoenix perp (30 days of 1h candles, mark closes) × 1.15,
// never below the market's floor (Vita config). Annualised by the number of bars actually returned, so it does not
// matter whether Phoenix emits bars on weekends. Without a realized-vol estimate from the last 2 hours there is no IV:
// the desk does not quote off the floor alone.
import { MARKETS, IV_RV_MULT, type MarketDef } from './config.ts';
import { candles, type Bar } from './phoenix.ts';

const WINDOW_DAYS = 30;
const MIN_BARS = 100;
export const RV_MAX_AGE_S = 2 * 3600;

export function realizedVol(bars: Bar[]): { rv: number; n: number; days: number } | null {
  const closes = bars.map((b) => (Number.isFinite(b.markClose) && (b.markClose as number) > 0 ? (b.markClose as number) : b.close)).filter((x) => Number.isFinite(x) && x > 0);
  if (closes.length < MIN_BARS) return null;
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  const mean = r.reduce((a, x) => a + x, 0) / r.length;
  const varS = r.reduce((a, x) => a + (x - mean) ** 2, 0) / (r.length - 1);
  const days = (bars[bars.length - 1].time - bars[0].time) / 86400;
  if (days <= 0) return null;
  const barsPerYear = (r.length * 365) / days;
  return { rv: Math.sqrt(varS * barsPerYear), n: r.length, days };
}

type VolState = { rv: number | null; bars: number; days: number; computedAt: number; error: string };
const state = new Map<string, VolState>();

export type Iv = { iv: number; source: string; rv: number | null; floor: number | null; computedAt: number | null };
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
  const fromRv = rv * IV_RV_MULT;
  const iv = Math.max(fromRv, m.ivFloor ?? 0);
  const source = m.ivFloor !== null && m.ivFloor >= fromRv ? `floor (${m.ivFloorSource}) above realized vol × ${IV_RV_MULT}`
    : `Phoenix ${m.ticker} 1h realized vol (${s.bars} bars, ${s.days.toFixed(1)} d) × ${IV_RV_MULT}`;
  return { iv, source, rv, floor: m.ivFloor, computedAt: s.computedAt };
}

export async function refreshVol(m: MarketDef) {
  const to = Math.floor(Date.now() / 1000);
  const prev = state.get(m.ticker);
  try {
    const bars = await candles(m.ticker, '1h', to - WINDOW_DAYS * 86400, to, 8);
    const final = bars.filter((b) => b.isFinal !== false);
    const r = realizedVol(final);
    if (!r) throw new Error(`only ${final.length} hourly bars`);
    state.set(m.ticker, { rv: r.rv, bars: r.n, days: r.days, computedAt: to, error: '' });
  } catch (e: any) {
    // keep the last good estimate if there is one; it is labeled with its time
    state.set(m.ticker, { rv: prev?.rv ?? null, bars: prev?.bars ?? 0, days: prev?.days ?? 0, computedAt: prev?.computedAt ?? 0, error: e.message });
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
