// xStock prices (Jupiter Price v3, one request for all mints every 10 s) and mint state from chain
// (ScaledUiAmount multiplier, pause, transfer hook) every 30 s.
//
// Units, checked against a live Price v3 response on 2026-12-02:
//   usdPrice           = USD per 1 UI token (≈ one share; NVDAx 150.99 vs stockData.price 151.22)
//   usdPricePrescaled  = usdPrice × multiplier in force = USD per 1.00000000 raw token
// The model underlying is the raw-token price: S_token = usdPrice × on-chain multiplier.
import { MARKETS, FEED_MAX_AGE_S, type MarketDef } from './config.ts';
import { fetchJupiterPrices, type JupPrice } from './jupiter.ts';
import { getMultipleAccounts } from './rpc.ts';
import { parseMint, effectiveMultiplier, multiplierBlackout, type MintInfo } from './mint.ts';

type PriceState = { p: JupPrice; at: number }; // at = unix seconds of the fetch
type MintState = { info: MintInfo; at: number; slot: number };
const prices = new Map<string, PriceState>();
const mints = new Map<string, MintState>();
/** Last ~3 h of (fetch time, usdPrice) per mint, for "price at 3:00 PM ET" decisions. */
const history = new Map<string, { t: number; usd: number }[]>();
export const priceHealth = { jupiterOkAt: 0, jupiterError: '', mintsOkAt: 0, mintsError: '' };

const nowS = () => Math.floor(Date.now() / 1000);

async function pollJupiter() {
  try {
    const { data } = await fetchJupiterPrices(MARKETS.map((m) => m.mint));
    const t = nowS();
    for (const m of MARKETS) {
      const p = data[m.mint];
      if (!p || !Number.isFinite(p.usdPrice) || p.usdPrice <= 0) continue; // Jupiter omits tokens with no reliable price
      prices.set(m.mint, { p, at: t });
      const h = history.get(m.mint) || [];
      h.push({ t, usd: p.usdPrice });
      while (h.length && h[0].t < t - 3 * 3600) h.shift();
      history.set(m.mint, h);
    }
    priceHealth.jupiterOkAt = t;
    priceHealth.jupiterError = '';
  } catch (e: any) {
    priceHealth.jupiterError = e.message;
  }
}

export async function pollMints() {
  try {
    const { slot, values } = await getMultipleAccounts(MARKETS.map((m) => m.mint));
    const t = nowS();
    MARKETS.forEach((m, i) => {
      const v = values[i];
      if (!v) return;
      try {
        mints.set(m.mint, { info: parseMint(v.data), at: t, slot });
      } catch (e: any) {
        priceHealth.mintsError = `${m.symbol}: ${e.message}`;
      }
    });
    priceHealth.mintsOkAt = t;
  } catch (e: any) {
    priceHealth.mintsError = e.message;
  }
}

let started = false;
export async function startPrices() {
  if (started) return;
  started = true;
  await Promise.all([pollJupiter(), pollMints()]);
  setInterval(pollJupiter, 10_000).unref();
  setInterval(pollMints, 30_000).unref();
}

export const mintState = (mint: string) => mints.get(mint) ?? null;
export const jupPrice = (mint: string) => prices.get(mint) ?? null;

export type Quoteable = {
  ok: boolean;
  reason?: string;
  usdPrice: number; // per UI token (≈ per share)
  mult: number; // multiplier in force, from chain
  tokenPrice: number; // per 1.00000000 raw token
  ageS: number;
  stale: boolean;
  mint: MintInfo | null;
};

/** Everything the desk needs about one market's price right now, with the reason it cannot quote, if any. */
export function marketPrice(m: MarketDef, t = nowS()): Quoteable {
  const p = prices.get(m.mint);
  const ms = mints.get(m.mint);
  const ageS = p ? t - p.at : Infinity;
  const mult = ms ? effectiveMultiplier(ms.info, t) : NaN;
  const out: Quoteable = { ok: true, usdPrice: p?.p.usdPrice ?? NaN, mult, tokenPrice: (p?.p.usdPrice ?? NaN) * mult, ageS, stale: ageS > FEED_MAX_AGE_S, mint: ms?.info ?? null };
  const fail = (reason: string) => ({ ...out, ok: false, reason });
  if (!p) return fail(`No Jupiter price for ${m.symbol} yet`);
  if (out.stale) return fail('Reference price is not updating. The desk is not quoting right now.');
  if (!ms) return fail(`${m.symbol} mint state not read from chain yet`);
  if (t - ms.at > 180) return fail(`${m.symbol} mint state is stale`);
  if (ms.info.paused) return fail(`${m.symbol} is paused by the issuer.`);
  if (ms.info.hookProgram) return fail(`${m.symbol} now has a transfer hook. New positions are off.`);
  const bo = multiplierBlackout(ms.info, t);
  if (bo.blackout) return fail(`${m.symbol} dividend update at ${new Date(bo.changeAt! * 1000).toISOString()}. Quotes resume at ${new Date(bo.resumesAt! * 1000).toISOString()}.`);
  return out;
}

/** usdPrice at the first fetch at or after `ts` (within 5 min). null when the server has no such sample. */
export function usdPriceAt(mint: string, ts: number): { usd: number; t: number } | null {
  const h = history.get(mint) || [];
  const s = h.find((x) => x.t >= ts);
  return s && s.t - ts <= 300 ? s : null;
}
