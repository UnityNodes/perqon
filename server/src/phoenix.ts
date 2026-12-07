// Phoenix perps REST: cached reads (Phoenix answers bursts with 429) and order-builder proxies that add Vita's
// Flight builder fields. Base URL from docs.phoenix.trade/api: https://perp-api.phoenix.trade
//
// Verified against live responses on 2026-12-02:
//   GET /v1/view/exchange/markets         -> array of markets with `symbol`, `baseLotsDecimals`, `leverageTiers`, ...
//   GET /v1/candles_v2/{symbol}?timeframe=&from=&to=   from/to in MILLISECONDS (seconds return an empty `bars`);
//       -> {symbol, timeframe, from, to, bars:[{time(ms), open, high, low, close, markOpen, markHigh, markLow, markClose, volume, volumeQuote, tradeCount, isFinal}], page:{hasMore}}
//   GET /v1/market/{symbol}/mark-price    -> {slot, slotIndex, symbol, markPrice:{price, slot}}
//   GET /v1/market/{symbol}/stats/latest  -> {symbol, timestamp_ms, mark_price, oracle_price, prev_day_mark_price, open_interest, day_volume_usd, ...}
//   GET /v1/users/{user}/trades_v2        -> requires trader_pda_index; {data:[{marketSymbol, signature, fillId, timestamp, baseLotsBefore, baseLotsAfter,
//       baseLotsDelta, price, realizedPnl, fees, liquidity, tradeType, ...}], prevCursor, nextCursor, hasMore}
// Request bodies of the /v1/ix/* builders and /v1/exchange/*-register-ixs: the proxy passes the client's body through and
// only sets the two Flight fields. The site's bodies (web/src/lib/perps-ix.js) follow Phoenix's public SDK
// (github.com/ellipsis-labs/rise-public) and the live API's error replies of 2026-12-04; nothing was sent with a funded
// account. Live facts: build-register-ixs needs traderAuthority AND txFeePayer and answers { instructions, traderPda,
// traderOnboarder, ... } with Phoenix as co-signer; /v1/view/exchange/status has `gated: true` (new accounts need an invite).
import { PHOENIX_API, PHOENIX_BUILDER_AUTHORITY, PHOENIX_FEE_COLLECTOR_TRADER, MARKETS, QuoteError, Unavailable } from './config.ts';
import { isPubkey } from './keys.ts';

const MAX_STALE_MS = 5 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const phoenixHealth = { okAt: 0, lastError: '', rateLimitedUntil: 0, calls: 0 };

/* --------- request spacing: at most one request every 250 ms, honour Retry-After --------- */
let chain: Promise<unknown> = Promise.resolve();
function spaced<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = phoenixHealth.rateLimitedUntil - Date.now();
    if (wait > 0) await sleep(Math.min(wait, 10_000));
    try {
      return await fn();
    } finally {
      await sleep(250);
    }
  });
  chain = run.catch(() => {});
  return run;
}

export class PhoenixError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`Phoenix HTTP ${status}: ${body.slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; text: string }> {
  return spaced(async () => {
    phoenixHealth.calls++;
    const r = await fetch(PHOENIX_API + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    if (r.status === 429) {
      const ra = Number(r.headers.get('retry-after')) || 5;
      phoenixHealth.rateLimitedUntil = Date.now() + ra * 1000;
    }
    if (r.ok) phoenixHealth.okAt = Date.now();
    else phoenixHealth.lastError = `${path}: HTTP ${r.status}`;
    return { status: r.status, text };
  });
}

/* --------- cached GET with single flight and stale-on-error --------- */
type Entry = { at: number; status: number; text: string; pending?: Promise<{ status: number; text: string }> };
const cache = new Map<string, Entry>();
export async function cachedGet(path: string, ttlMs: number): Promise<{ status: number; text: string; cached: boolean; stale?: boolean }> {
  const e = cache.get(path);
  if (e && e.status === 200 && Date.now() - e.at < ttlMs) return { status: e.status, text: e.text, cached: true };
  if (e?.pending) return { ...(await e.pending), cached: true };
  const pending = request('GET', path);
  cache.set(path, { at: e?.at ?? 0, status: e?.status ?? 0, text: e?.text ?? '', pending });
  try {
    const r = await pending;
    if (r.status === 200 || !e || e.status !== 200 || Date.now() - e.at > MAX_STALE_MS) cache.set(path, { at: Date.now(), status: r.status, text: r.text });
    else {
      // keep serving the last good body when Phoenix errors (429 most often)
      cache.set(path, { at: e.at, status: e.status, text: e.text });
      return { status: e.status, text: e.text, cached: true, stale: true };
    }
    if (cache.size > 2000) for (const k of [...cache.keys()].slice(0, 500)) cache.delete(k);
    return { ...r, cached: false };
  } catch (err) {
    if (e && e.status === 200 && Date.now() - e.at <= MAX_STALE_MS) {
      cache.set(path, { at: e.at, status: e.status, text: e.text });
      return { status: e.status, text: e.text, cached: true, stale: true };
    }
    cache.delete(path);
    throw err;
  }
}
async function getJson(path: string, ttlMs: number) {
  const r = await cachedGet(path, ttlMs);
  if (r.status !== 200) throw new PhoenixError(r.status, r.text);
  return JSON.parse(r.text);
}

/* --------- market data --------- */
export const STOCK_SYMBOLS = new Set(MARKETS.map((m) => m.ticker));
export function assertSymbol(s: string | undefined | null): string {
  const u = (s || '').toUpperCase();
  if (!STOCK_SYMBOLS.has(u)) throw new QuoteError('Unknown perps symbol');
  return u;
}

export async function markets(): Promise<any[]> {
  const j = await getJson('/v1/view/exchange/markets', 15_000);
  return Array.isArray(j) ? j : [];
}
export async function market(symbol: string) {
  return (await markets()).find((m) => m.symbol === symbol) ?? null;
}
/** Exchange addresses (global config, vault, trader index, buffer, withdraw queue): what deposits and withdrawals need. */
export const exchangeKeys = () => getJson('/v1/view/exchange/keys', 60_000);
export const markPrice = (symbol: string) => getJson(`/v1/market/${symbol}/mark-price`, 15_000);
export const statsLatest = (symbol: string) => getJson(`/v1/market/${symbol}/stats/latest`, 15_000);
/** NOT VERIFIED response shape (documented route). */
export const fundingRates = (symbol: string) => getJson(`/v1/funding/${symbol}/rates`, 60_000);

/* --------- candles --------- */
export const TIMEFRAMES: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const CANDLE_TTL: Record<string, number> = { '1m': 10_000, '5m': 30_000, '15m': 60_000, '1h': 120_000, '4h': 300_000, '1d': 600_000 };
export type Bar = { time: number; open: number; high: number; low: number; close: number; markClose?: number; volume?: number; isFinal?: boolean };

/** Candles between two unix-second times; Phoenix takes milliseconds. Follows page.hasMore by moving `from` forward. */
export async function candles(symbol: string, tf: string, fromS: number, toS: number, maxPages = 6): Promise<{ bars: Bar[]; stale: boolean }> {
  const step = TIMEFRAMES[tf];
  if (!step) throw new QuoteError('timeframe must be one of ' + Object.keys(TIMEFRAMES).join(' '));
  if (!(toS > fromS)) throw new QuoteError('`to` must be after `from`');
  // round to the bucket so nearby requests share a cache entry
  let from = Math.floor(fromS / step) * step;
  const to = Math.ceil(toS / step) * step;
  const out: Bar[] = [];
  let stale = false; // a page was served from the last-good cache because Phoenix errored (429/outage)
  for (let page = 0; page < maxPages; page++) {
    const r = await cachedGet(`/v1/candles_v2/${symbol}?timeframe=${tf}&from=${from * 1000}&to=${to * 1000}`, CANDLE_TTL[tf]);
    if (r.status !== 200) throw new PhoenixError(r.status, r.text);
    if (r.stale) stale = true;
    const j = JSON.parse(r.text);
    const bars: any[] = Array.isArray(j?.bars) ? j.bars : [];
    for (const b of bars) {
      out.push({ time: Math.floor(Number(b.time) / 1000), open: b.open, high: b.high, low: b.low, close: b.close, markClose: b.markClose, volume: b.volume, isFinal: b.isFinal });
    }
    if (!j?.page?.hasMore || !bars.length) break;
    const last = Math.floor(Number(bars[bars.length - 1].time) / 1000);
    if (last + step <= from) break;
    from = last + step;
    if (from >= to) break;
  }
  const seen = new Set<number>();
  const deduped = out.filter((b) => (seen.has(b.time) ? false : (seen.add(b.time), true))).sort((a, b) => a.time - b.time);
  return { bars: deduped, stale };
}

/* --------- user data (5 s cache) --------- */
const USER_ROUTES: Record<string, (w: string) => string> = {
  positions: (w) => `/v1/users/${w}/positions`, // NOT VERIFIED whether trader_pda_index is required here
  orders: (w) => `/v1/users/${w}/orders_v2`, // NOT VERIFIED shape
  trades: (w) => `/v1/users/${w}/trades_v2`, // verified: needs trader_pda_index
  funding: (w) => `/v1/trader/${w}/funding-history`, // NOT VERIFIED shape
  collateral: (w) => `/v1/users/${w}/collateral-history-v2`, // NOT VERIFIED shape
  state: (w) => `/v1/trader/state/${w}`, // NOT VERIFIED shape
  invite: (w) => `/v1/invite/check/${w}`, // NOT VERIFIED shape
};
const PASS_QUERY = ['limit', 'cursor', 'nextCursor', 'prevCursor', 'trader_pda_index', 'market', 'symbol', 'from', 'to'];
export async function userData(what: string, wallet: string, query: URLSearchParams) {
  const route = USER_ROUTES[what];
  if (!route) throw new QuoteError('unknown perps user route');
  if (!isPubkey(wallet)) throw new QuoteError('not a Solana address');
  const q = new URLSearchParams();
  for (const k of PASS_QUERY) {
    const v = query.get(k);
    if (v !== null && /^[\w.\-=+/]{1,200}$/.test(v)) q.set(k, v);
  }
  if (['positions', 'orders', 'trades', 'collateral'].includes(what) && !q.has('trader_pda_index')) q.set('trader_pda_index', '0');
  // Phoenix rejects orders_v2 without a limit (seen by the site against the live API); same default for the other lists
  if (['orders', 'trades', 'collateral'].includes(what) && !q.has('limit')) q.set('limit', '50');
  const path = route(wallet) + (q.size ? `?${q}` : '');
  return cachedGet(path, 5_000);
}

/** trades_v2 for the attribution loop (verified shape). */
export async function userTrades(wallet: string, limit = 100): Promise<any[]> {
  const j = await getJson(`/v1/users/${wallet}/trades_v2?trader_pda_index=0&limit=${limit}`, 30_000);
  return Array.isArray(j?.data) ? j.data : [];
}

/* --------- transaction builders --------- */
export const builderConfigured = () => isPubkey(PHOENIX_BUILDER_AUTHORITY) && isPubkey(PHOENIX_FEE_COLLECTOR_TRADER);
const ORDER_ROUTES: Record<string, string> = {
  market: '/v1/ix/place-isolated-market-order',
  limit: '/v1/ix/place-isolated-limit-order',
  'limit-with-conditionals': '/v1/ix/place-isolated-limit-order-with-conditionals',
};
const TPSL_ROUTES: Record<string, string> = {
  'stop-loss': '/v1/ix/place-stop-loss-order',
  'position-conditional': '/v1/ix/place-position-conditional-order',
  'cancel-stop-loss': '/v1/ix/cancel-stop-loss-order',
  'cancel-conditional': '/v1/ix/cancel-conditional-order',
};
const plainBody = (b: any) => {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new QuoteError('body must be a JSON object');
  const s = JSON.stringify(b);
  if (s.length > 16_000) throw new QuoteError('body too large');
  return JSON.parse(s);
};

/** Builds an order transaction through Phoenix with Vita's Flight builder code. Field names `flightBuilderAuthority`
 *  and `flightFeeCollectorTrader` were checked by the caller; the rest of the body is the client's, unchanged. */
export async function buildOrder(kind: string, params: any) {
  const path = ORDER_ROUTES[kind];
  if (!path) throw new QuoteError('kind must be one of ' + Object.keys(ORDER_ROUTES).join(', '));
  if (!builderConfigured()) throw new Unavailable('Perps orders are off: PHOENIX_BUILDER_AUTHORITY / PHOENIX_FEE_COLLECTOR_TRADER are not set');
  const body = { ...plainBody(params), flightBuilderAuthority: PHOENIX_BUILDER_AUTHORITY, flightFeeCollectorTrader: PHOENIX_FEE_COLLECTOR_TRADER };
  return request('POST', path, body);
}

/** TP/SL builders. NOT VERIFIED whether these routes accept Flight fields, so none are added. */
export async function buildTpsl(kind: string, params: any) {
  const path = TPSL_ROUTES[kind];
  if (!path) throw new QuoteError('kind must be one of ' + Object.keys(TPSL_ROUTES).join(', '));
  return request('POST', path, plainBody(params));
}

/** Onboarding without a referral code: build-register-ixs (traderAuthority + txFeePayer), then send-register-ixs with the
 *  wallet-signed transaction (Phoenix adds its co-signature and sends). While the exchange is gated Phoenix may refuse the send. */
export async function register(step: string, params: any) {
  const body = plainBody(params);
  if (!isPubkey(body.traderAuthority)) throw new QuoteError('traderAuthority is required');
  if (step === 'build') return request('POST', '/v1/exchange/build-register-ixs', body);
  if (step === 'send') {
    if (typeof body.transaction !== 'string') throw new QuoteError('transaction (base64) is required');
    return request('POST', '/v1/exchange/send-register-ixs', body);
  }
  throw new QuoteError('step must be build or send');
}
