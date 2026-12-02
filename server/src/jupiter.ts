// Jupiter: Price API v3 (keyless lite-api) and Swap V2 order/execute (needs JUPITER_API_KEY, kept server-side).
import { JUPITER_PRICE_URL, JUPITER_SWAP_URL, JUPITER_API_KEY, MARKETS, USDC_MINT, Unavailable, QuoteError } from './config.ts';
import { isPubkey } from './keys.ts';

/** One entry of the Price v3 response. Field names verified against a live response on 2026-12-02. */
export type JupPrice = {
  usdPrice: number;
  decimals: number;
  blockId: number;
  priceChange24h: number | null;
  liquidity?: number;
  createdAt?: string;
  stockData?: { id: string; price: number; mcap?: number; updatedAt?: string };
  scaledUiConfig?: { multiplier: number; newMultiplier: number; newMultiplierEffectiveAt: string; usdPricePrescaled?: number };
};

/** Fetches prices for up to 50 mints in one request. Returns the raw body too (for the roll snapshot hash). */
export async function fetchJupiterPrices(mints: string[]): Promise<{ raw: string; data: Record<string, JupPrice>; url: string }> {
  if (mints.length > 50) throw new Error('Price v3 takes at most 50 ids');
  const url = `${JUPITER_PRICE_URL}?ids=${mints.join(',')}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const raw = await r.text();
  if (!r.ok) throw new Error(`Jupiter price HTTP ${r.status}: ${raw.slice(0, 200)}`);
  return { raw, data: JSON.parse(raw), url };
}

/* ---------------- Swap V2 proxy ---------------- */
const SPOT_MINTS = new Set([USDC_MINT, ...MARKETS.map((m) => m.mint)]);
export const swapEnabled = () => !!JUPITER_API_KEY;
const noKey = () => new Unavailable('Spot is off: JUPITER_API_KEY is not set on the server');

/** GET /swap/v2/order. Only USDC <-> xStocks pairs. Returns Jupiter's JSON unchanged. */
export async function spotOrder(q: Record<string, string | undefined>) {
  if (!swapEnabled()) throw noKey();
  const { inputMint, outputMint, amount, taker } = q;
  if (!inputMint || !outputMint || !SPOT_MINTS.has(inputMint) || !SPOT_MINTS.has(outputMint) || inputMint === outputMint) throw new QuoteError('Spot pairs are USDC to an xStock or back');
  if (inputMint !== USDC_MINT && outputMint !== USDC_MINT) throw new QuoteError('Spot pairs are USDC to an xStock or back');
  if (!amount || !/^[1-9]\d{0,19}$/.test(amount)) throw new QuoteError('amount must be a positive integer in raw units');
  if (taker !== undefined && !isPubkey(taker)) throw new QuoteError('taker is not a Solana address');
  const params = new URLSearchParams({ inputMint, outputMint, amount });
  if (taker) params.set('taker', taker);
  const r = await fetch(`${JUPITER_SWAP_URL}/order?${params}`, { headers: { 'x-api-key': JUPITER_API_KEY }, signal: AbortSignal.timeout(15_000) });
  const body = await r.text();
  return { status: r.status, body };
}

/** POST /swap/v2/execute with {signedTransaction, requestId}. */
export async function spotExecute(b: any) {
  if (!swapEnabled()) throw noKey();
  if (typeof b?.signedTransaction !== 'string' || typeof b?.requestId !== 'string') throw new QuoteError('signedTransaction and requestId are required');
  const r = await fetch(`${JUPITER_SWAP_URL}/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': JUPITER_API_KEY },
    body: JSON.stringify({ signedTransaction: b.signedTransaction, requestId: b.requestId }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: r.status, body: await r.text() };
}
