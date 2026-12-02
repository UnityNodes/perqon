// Client for the desk server's HTTP API (docs/04_КОД.md §3.4). The base URL comes from
// VITE_API_URL. The server is written in parallel, so every response goes through a small
// normalizer that accepts the shape below (and a few obvious aliases). Shapes we expect:
//
//   GET /api/session          { state: 'open'|'pre'|'after'|'overnight'|'weekend'|'holiday'|'closed',
//                               nextTransitionTs, bellTs, holiday: bool, ts }
//   GET /api/markets          [{ symbol:'NVDAx', ticker:'NVDA', name, mint, price, stockPrice, change (percent),
//                                multiplier, options, perps, spot, paused, iv, multiplierUpdateTs, perpSymbol }]
//   GET /api/expiries?market  [{ ts, epoch? }]              ts = expiry, 3:00 PM ET, unix seconds
//   GET /api/limits?market&wallet  { minSize, maxSize (tokens), premium24h, premiumLimit24h, resetTs }
//   GET /api/chain?market&expiry&size&kind
//                             { spot, multiplier, iv, ts, pricedOffClose,
//                               rows: [{ strike, call: { bid, ask, mark, delta, oi, full }, put: {...} }] }
//                             bid/ask/mark are USDC per 1.0 token; strike is USD per share
//   POST /api/quote           body { market, action, strike, expiry, size, wallet, position? }
//                             -> { quote (base64, 190 bytes), signature (base64), premium, fee, receive,
//                                  validUntil, vault, position, quoter? }
//   GET /api/positions/:wallet [{ address, closeValue?, modelValue?, events: [{ kind, ts, sig, usdc? }] }]
//   GET /api/pool             { estimate: { premiumsIn, premiumsPaid, feesIn, openValue, result, ts },
//                               rolling: bool, juniorTx? }
//   GET /api/epochs           [{ epoch, rollTx, pricesUrl? }]
//   GET /api/desk             { quoting, lastQuoteTs, uptime24h, modelVersion, iv: { NVDAx: 0.48 },
//                               flows: [{ kind, amount, ts, sig }] }
//   GET /api/receipts         [{ title, market, outcome, steps: [{ label, ts, sig }] }]
//   GET /api/facts/kamino     { ts, markets: [{ symbol, supplyApy (percent) }], source }
//   GET /api/perps/candles?symbol&tf&from&to  [{ time, open, high, low, close }]
import { API_URL } from './env.js';

export class ApiError extends Error {
  constructor(message, { status, unreachable } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.unreachable = !!unreachable;
  }
}

const listeners = new Set();
let reachable = null; // null = unknown yet
/** Subscribe to desk reachability changes: cb(true|false). */
export function onReachability(cb) {
  listeners.add(cb);
  if (reachable !== null) cb(reachable);
  return () => listeners.delete(cb);
}
export const isReachable = () => reachable;
function setReachable(v) {
  if (reachable === v) return;
  reachable = v;
  listeners.forEach((cb) => cb(v));
}

async function call(path, { body, timeout = 10000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  let r;
  try {
    r = await fetch(API_URL + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch {
    setReachable(false);
    throw new ApiError("Can't reach the desk right now.", { unreachable: true });
  } finally {
    clearTimeout(t);
  }
  const type = r.headers.get('content-type') || '';
  if (!type.includes('json')) {
    // a static host answering with an HTML 404 means there is no desk behind this URL
    setReachable(false);
    throw new ApiError("Can't reach the desk right now.", { status: r.status, unreachable: true });
  }
  const j = await r.json().catch(() => ({}));
  if (r.status >= 500) {
    setReachable(false);
    throw new ApiError(j.error || "Can't reach the desk right now.", { status: r.status, unreachable: true });
  }
  setReachable(true);
  if (!r.ok) throw new ApiError(j.error || j.message || `The desk refused this (${r.status}).`, { status: r.status });
  return j;
}

const q = (o) =>
  Object.entries(o)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');

const num = (x) => (x == null || x === '' ? null : Number(x));
const arr = (j, key) => (Array.isArray(j) ? j : Array.isArray(j?.[key]) ? j[key] : []);

/* ---------- normalizers ---------- */

function normSession(j) {
  const state = String(j.state || j.session || 'closed').toLowerCase();
  return {
    state,
    nextTransitionTs: num(j.nextTransitionTs ?? j.next_transition_ts ?? j.nextTransition),
    bellTs: num(j.bellTs ?? j.closeTs ?? j.nextClose ?? j.bell_ts),
    holiday: !!(j.holiday || state === 'holiday'),
    ts: num(j.ts) ?? Math.floor(Date.now() / 1000),
  };
}

function normMarket(m) {
  return {
    symbol: m.symbol,
    ticker: m.ticker || String(m.symbol || '').replace(/x$/, ''),
    name: m.name || '',
    mint: m.mint,
    price: num(m.price ?? m.xstockPrice ?? m.usdPrice),
    stockPrice: num(m.stockPrice ?? m.stock_price),
    change: num(m.change ?? m.change24h ?? m.priceChange24h),
    multiplier: num(m.multiplier) ?? 1,
    options: m.options !== false,
    perps: !!m.perps,
    spot: m.spot !== false,
    paused: !!m.paused,
    iv: num(m.iv),
    multiplierUpdateTs: num(m.multiplierUpdateTs ?? m.newMultiplierEffectiveTs),
    perpSymbol: m.perpSymbol || m.ticker || null,
  };
}

function normLeg(l) {
  if (!l) return null;
  return {
    bid: num(l.bid),
    ask: num(l.ask),
    mark: num(l.mark),
    delta: num(l.delta),
    oi: num(l.oi ?? l.vitaOi) ?? 0,
    full: !!(l.full || l.capFull),
  };
}

function normChain(j) {
  const rows = (j.rows || []).map((r) => ({
    strike: num(r.strike),
    call: normLeg(r.call || (r.kind === 'call' ? r : null)),
    put: normLeg(r.put || (r.kind === 'put' ? r : null)),
  }));
  rows.sort((a, b) => a.strike - b.strike);
  return {
    spot: num(j.spot ?? j.price),
    multiplier: num(j.multiplier) ?? 1,
    iv: num(j.iv),
    ts: num(j.ts) ?? Math.floor(Date.now() / 1000),
    expiry: num(j.expiry),
    pricedOffClose: !!j.pricedOffClose,
    rows,
  };
}

/* ---------- endpoints ---------- */

export const api = {
  session: async () => normSession(await call('/api/session')),
  markets: async () => arr(await call('/api/markets'), 'markets').map(normMarket),
  expiries: async (market) =>
    arr(await call(`/api/expiries?${q({ market })}`), 'expiries')
      .map((e) => (typeof e === 'number' ? { ts: e } : { ts: num(e.ts ?? e.expiry), epoch: num(e.epoch) }))
      .filter((e) => e.ts),
  limits: async (market, wallet) => {
    const j = await call(`/api/limits?${q({ market, wallet })}`);
    return {
      minSize: num(j.minSize) ?? (j.minSizeRaw != null ? Number(j.minSizeRaw) / 1e8 : null),
      maxSize: num(j.maxSize) ?? (j.maxSizeRaw != null ? Number(j.maxSizeRaw) / 1e8 : null),
      premium24h: num(j.premium24h ?? j.wallet?.premium24h),
      premiumLimit24h: num(j.premiumLimit24h ?? j.wallet?.premiumLimit24h),
      resetTs: num(j.resetTs ?? j.wallet?.resetTs),
    };
  },
  chain: async ({ market, expiry, size, kind }) => normChain(await call(`/api/chain?${q({ market, expiry, size, kind })}`)),
  quote: (body) => call('/api/quote', { body, timeout: 15000 }),
  positions: async (wallet) => arr(await call(`/api/positions/${wallet}`), 'positions'),
  pool: () => call('/api/pool'),
  epochs: async () => arr(await call('/api/epochs'), 'epochs'),
  desk: () => call('/api/desk'),
  receipts: async () => arr(await call('/api/receipts'), 'receipts'),
  kamino: () => call('/api/facts/kamino'),
  candles: async ({ symbol, tf, from, to }) =>
    arr(await call(`/api/perps/candles?${q({ symbol, tf, from, to })}`), 'candles')
      .map((c) => (Array.isArray(c) ? { time: c[0], open: c[1], high: c[2], low: c[3], close: c[4] } : c))
      .map((c) => ({ time: Number(c.time), open: +c.open, high: +c.high, low: +c.low, close: +c.close }))
      .filter((c) => c.time && isFinite(c.close)),
};
