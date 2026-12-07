// Jupiter: Price API v3 (keyless lite-api), Swap V2 order/execute and Lend Earn (api.jup.ag; the key is
// optional and stays on the server when set).
import {
  JUPITER_PRICE_URL, JUPITER_SWAP_URL, JUPITER_LEND_URL, JUPITER_API_KEY, MARKETS, MAINNET_USDC_MINT, NETWORK, Unavailable, QuoteError,
} from './config.ts';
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

/** The mint Jupiter knows for one of the desk's chain mints: the market's mainnet mint, or the mint itself. */
export const priceMintOf = (mint: string): string => MARKETS.find((m) => m.mint === mint)?.priceMint ?? mint;

/**
 * Fetches prices for up to 50 mints in one request. Callers pass the desk's CHAIN mints and read the answer by chain
 * mint; on devnet (mock mints) the request carries each market's mainnet `priceMint` instead, since Jupiter prices only
 * mainnet tokens. `raw` is Jupiter's body untouched (hashed on chain for the roll proof); `url` is what was requested.
 */
export async function fetchJupiterPrices(
  mints: string[], toPriceMint: (mint: string) => string = priceMintOf,
): Promise<{ raw: string; data: Record<string, JupPrice>; url: string }> {
  if (mints.length > 50) throw new Error('Price v3 takes at most 50 ids');
  const asked = mints.map(toPriceMint);
  const url = `${JUPITER_PRICE_URL}?ids=${asked.join(',')}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const raw = await r.text();
  if (!r.ok) throw new Error(`Jupiter price HTTP ${r.status}: ${raw.slice(0, 200)}`);
  const body: Record<string, JupPrice> = JSON.parse(raw);
  if (asked.every((a, i) => a === mints[i])) return { raw, data: body, url };
  const data: Record<string, JupPrice> = { ...body };
  mints.forEach((mint, i) => {
    if (asked[i] === mint) return;
    if (!mints.includes(asked[i])) delete data[asked[i]]; // the mainnet mint is not part of a devnet answer
    if (body[asked[i]] !== undefined) data[mint] = body[asked[i]];
  });
  return { raw, data, url };
}

/* ---------------- token logo ---------------- */
/** The token's logo from Jupiter Tokens v2 (keyless lite-api; field "icon" checked live on 2026-12-03). */
export async function tokenIcon(mint: string): Promise<{ body: Buffer; type: string } | null> {
  const r = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) return null;
  const list: any = await r.json();
  const t = Array.isArray(list) ? list.find((x: any) => x?.id === mint) : null;
  const url = typeof t?.icon === 'string' && t.icon.startsWith('https://') ? t.icon : null;
  if (!url) return null;
  const img = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const type = img.headers.get('content-type') || '';
  if (!img.ok || !type.startsWith('image/')) return null;
  const body = Buffer.from(await img.arrayBuffer());
  return body.length > 100 && body.length < 512_000 ? { body, type } : null;
}

/* ---------------- rate limit towards api.jup.ag ---------------- */
// Without a key api.jup.ag answers at a lower rate. Measured 2026-12-03 from the response headers:
// lend allows 5 requests per 10 s (x-ratelimit-current + x-ratelimit-remaining = 5). The free key
// gives 1 request per second (docs/04_КОД.md §5). We stay one under the keyless cap.
type LimiterOpts = { max: number; windowMs: number; maxWaitMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> };
/** Sliding-window limiter. acquire() resolves when a call may go out, or rejects with 429 past maxWaitMs. */
export function makeLimiter({ max, windowMs, maxWaitMs, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: LimiterOpts) {
  const sent: number[] = []; // send times, including reserved future slots
  return async function acquire() {
    const t = now();
    while (sent.length && t - sent[0] >= windowMs) sent.shift();
    const at = sent.length < max ? t : sent[sent.length - max] + windowMs;
    if (at - t > maxWaitMs) throw new QuoteError('Jupiter is busy for this desk. Try again in a few seconds.', 429);
    sent.push(at);
    if (at > t) await sleep(at - t);
  };
}
const perWindow = JUPITER_API_KEY ? 10 : 4;
const limits = { swap: makeLimiter({ max: perWindow, windowMs: 10_000, maxWaitMs: 8_000 }), lend: makeLimiter({ max: perWindow, windowMs: 10_000, maxWaitMs: 8_000 }) };

async function jup(product: keyof typeof limits, url: string, init: RequestInit = {}, timeoutMs = 15_000) {
  await limits[product]();
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (JUPITER_API_KEY) headers['x-api-key'] = JUPITER_API_KEY;
  const r = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  const body = await r.text();
  if (r.status === 429) return { status: 429, body: JSON.stringify({ error: 'Jupiter is rate limiting this desk. Try again in a few seconds.' }) };
  return { status: r.status, body };
}

/* ---------------- Swap V2 proxy ---------------- */
const SPOT_MINTS = new Set([MAINNET_USDC_MINT, ...MARKETS.map((m) => m.priceMint)]);
/** Spot and Cash go through Jupiter, which trades mainnet tokens only: off on devnet. */
const mainnetOnly = (what: string) => {
  if (NETWORK !== 'mainnet') throw new Unavailable(`${what} is mainnet-only: this desk runs on ${NETWORK} with test tokens, which Jupiter does not list`);
};
/** Swap V2 answers without a key too (checked 2026-12-03: /order returned a route and a requestId). */
export const swapEnabled = () => NETWORK === 'mainnet';
export const jupiterKeyed = () => !!JUPITER_API_KEY;

/** GET /swap/v2/order. Only USDC <-> xStocks pairs. Returns Jupiter's JSON unchanged. */
export async function spotOrder(q: Record<string, string | undefined>) {
  mainnetOnly('Spot trading');
  const { inputMint, outputMint, amount, taker } = q;
  if (!inputMint || !outputMint || !SPOT_MINTS.has(inputMint) || !SPOT_MINTS.has(outputMint) || inputMint === outputMint) throw new QuoteError('Spot pairs are USDC to an xStock or back');
  if (inputMint !== MAINNET_USDC_MINT && outputMint !== MAINNET_USDC_MINT) throw new QuoteError('Spot pairs are USDC to an xStock or back');
  if (!amount || !/^[1-9]\d{0,19}$/.test(amount)) throw new QuoteError('amount must be a positive integer in raw units');
  if (taker !== undefined && !isPubkey(taker)) throw new QuoteError('taker is not a Solana address');
  const params = new URLSearchParams({ inputMint, outputMint, amount });
  if (taker) params.set('taker', taker);
  return jup('swap', `${JUPITER_SWAP_URL}/order?${params}`);
}

/** POST /swap/v2/execute with {signedTransaction, requestId}. NOT VERIFIED live: it needs a signed mainnet swap. */
export async function spotExecute(b: any) {
  mainnetOnly('Spot trading');
  if (typeof b?.signedTransaction !== 'string' || typeof b?.requestId !== 'string') throw new QuoteError('signedTransaction and requestId are required');
  return jup('swap', `${JUPITER_SWAP_URL}/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signedTransaction: b.signedTransaction, requestId: b.requestId }),
  }, 60_000);
}

/* ---------------- Lend Earn (Cash) ---------------- */
// Jupiter Lend Earn, USDC only. Endpoints and field meanings from developers.jup.ag/docs/lend/earn/api.md
// and the OpenAPI reference (rates "in 1e4 decimals"); field names checked against live responses on 2026-12-03.
// The transactions come from Jupiter unsigned; the wallet signs and the site sends them. Vita takes no fee here.

/** The USDC market out of GET /earn/tokens. */
export function readLendUsdc(tokens: any) {
  const t = Array.isArray(tokens) ? tokens.find((x) => x?.assetAddress === MAINNET_USDC_MINT) : null;
  if (!t) throw new Unavailable('Jupiter Lend lists no USDC market right now');
  const r = (v: unknown) => Number(v) / 1e4;
  return {
    jlMint: String(t.address),
    apy: r(t.totalRate),
    supplyApy: r(t.supplyRate),
    rewardsApy: r(t.rewardsRate),
    usdcPerShare: Number(t.convertToAssets) / 10 ** Number(t.decimals ?? 6),
    withdrawableUsdc: String(t.liquiditySupplyData?.withdrawable ?? ''),
  };
}

/** One wallet's USDC position out of GET /earn/positions?users=. Raw strings; zero when it has none. */
export function readLendPosition(list: any) {
  const p = Array.isArray(list) ? list.find((x) => x?.token?.assetAddress === MAINNET_USDC_MINT) : null;
  return { shares: String(p?.shares ?? '0'), usdcRaw: String(p?.underlyingAssets ?? '0') };
}

const RAW_INT = /^[1-9]\d{0,19}$/;
/** Request body for POST /earn/{deposit|withdraw|redeem}. deposit and withdraw take USDC raw units, redeem takes shares. */
export function lendBody(kind: string, b: any) {
  if (kind !== 'deposit' && kind !== 'withdraw' && kind !== 'redeem') throw new QuoteError('kind must be deposit, withdraw or redeem');
  const signer = String(b?.signer ?? '');
  if (!isPubkey(signer)) throw new QuoteError('signer is not a Solana address');
  const field = kind === 'redeem' ? 'shares' : 'amount';
  const v = String(b?.[field] ?? '');
  if (!RAW_INT.test(v)) throw new QuoteError(`${field} must be a positive integer in raw units`);
  return { asset: MAINNET_USDC_MINT, signer, [field]: v };
}

export async function lendTokens() {
  mainnetOnly('Cash (Jupiter Lend)');
  const r = await jup('lend', `${JUPITER_LEND_URL}/earn/tokens`);
  if (r.status !== 200) throw new Unavailable(`Jupiter Lend answered HTTP ${r.status}`);
  return readLendUsdc(JSON.parse(r.body));
}

export async function lendPosition(wallet: string) {
  if (!isPubkey(wallet)) throw new QuoteError('wallet is not a Solana address');
  mainnetOnly('Cash (Jupiter Lend)');
  const r = await jup('lend', `${JUPITER_LEND_URL}/earn/positions?users=${wallet}`);
  if (r.status !== 200) throw new Unavailable(`Jupiter Lend answered HTTP ${r.status}`);
  return readLendPosition(JSON.parse(r.body));
}

/** Returns Jupiter's {transaction} (unsigned, base64) or its error, unchanged. */
export async function lendBuild(kind: string, b: any) {
  const body = lendBody(kind, b);
  mainnetOnly('Cash (Jupiter Lend)');
  return jup('lend', `${JUPITER_LEND_URL}/earn/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
