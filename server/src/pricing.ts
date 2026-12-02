// Desk pricing: Black-Scholes (r = 0) with one model IV per market, plus a spread that widens
// outside regular hours and on stale feeds. All prices are per 1 token in USDC.

const N = (x: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
};
const pdf = (x: number) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

export function bs(S: number, K: number, years: number, iv: number, isCall: boolean) {
  const T = Math.max(years, 1 / (365 * 24 * 60));
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v;
  const d2 = d1 - v;
  const call = S * N(d1) - K * N(d2);
  const price = isCall ? call : call - S + K;
  return {
    price: Math.max(price, 0),
    delta: isCall ? N(d1) : N(d1) - 1,
    gamma: pdf(d1) / (S * v),
    theta: -(S * pdf(d1) * iv) / (2 * Math.sqrt(T)) / 365,
    vega: (S * pdf(d1) * Math.sqrt(T)) / 100,
  };
}

/** Strike grid: 9 strikes around spot. */
export function strikeGrid(spot: number) {
  const step = spot < 100 ? 1 : spot < 200 ? 2.5 : spot < 400 ? 5 : 10;
  const c = Math.round(spot / step) * step;
  return Array.from({ length: 9 }, (_, i) => +(c + (i - 4) * step).toFixed(2));
}

export type SpreadCtx = { session: 'open' | 'extended' | 'closed'; stale: boolean };
export function spreadMult(ctx: SpreadCtx) {
  let m = ctx.session === 'open' ? 1 : ctx.session === 'extended' ? 1.5 : 2;
  if (ctx.stale) m *= 1.5;
  return m;
}

/** Two-way desk price per 1 token. */
export function deskPrice(S: number, K: number, years: number, iv: number, isCall: boolean, ctx: SpreadCtx) {
  const g = bs(S, K, years, iv, isCall);
  const half = Math.max(0.01, g.price * 0.03) * spreadMult(ctx);
  const bid = Math.max(0, g.price - half);
  const ask = g.price + half;
  return { mark: g.price, bid, ask, ...g };
}

/** Round a per-token price × size to USDC raw units: asks up, bids down. */
export function premiumRaw(pricePerToken: number, sizeTokens: number, side: 'ask' | 'bid') {
  // whole 0.0001 USDC steps so the UI shows exact 4-decimal amounts
  const x = pricePerToken * sizeTokens * 1e4;
  return BigInt(side === 'ask' ? Math.ceil(x - 1e-6) : Math.floor(x + 1e-6)) * 100n;
}
