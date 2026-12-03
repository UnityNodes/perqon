// Read side of perps: Phoenix data through the desk proxy (server/src/phoenix.ts).
// Verified shapes (GET on 2026-12-03): /api/perps/market/:symbol -> { symbol, market: { baseLotsDecimals,
// tickSize, takerFee, makerFee, maxLeverage, calendar: { id, nextMarketTransitionUtc }, marketStatus },
// mark: { markPrice: { price } }, stats: { mark_price, oracle_price, prev_day_mark_price, open_interest,
// day_volume_usd, day_volume_base, current_funding_rate, eight_hour_funding_rate, annualized_funding_rate } };
// /user/:w/state -> { snapshot: { capabilities: { state }, subaccounts: [] } };
// /user/:w/invite -> { whitelisted, whitelisted_at, invite_code_used }; trades_v2 rows (phoenix.ts header).
// Wallets without a Phoenix account get 404 { error: 'User not found' } on the list routes.
// Positions, orders, funding and collateral row shapes are NOT VERIFIED: the tables show the
// fields Phoenix sends, with names made readable.
import { api, ApiError } from './api.js';
import { usdc, price, tokens, dateTimeET, short, esc } from './format.js';
import { txUrl } from './env.js';

export const NO_ACCOUNT = 'No Phoenix account for this wallet yet.';
export const BUILDER_OFF = 'Perps trading opens once the Vita builder code is registered with Phoenix.';

export const isNoAccount = (e) => e instanceof ApiError && e.status === 404 && /user not found/i.test(e.message || '');

const n = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

/** Market header numbers from /api/perps/market/:symbol. Funding is in percent per hour as Phoenix reports it. */
export function readMarket(j) {
  const s = j?.stats && !j.stats.error ? j.stats : {};
  const mk = j?.market || {};
  const mark = n(j?.mark?.markPrice?.price) ?? n(s.mark_price);
  const prev = n(s.prev_day_mark_price);
  return {
    symbol: j?.symbol || null,
    mark,
    oracle: n(s.oracle_price),
    change: mark != null && prev ? (mark / prev - 1) * 100 : null,
    openInterest: n(s.open_interest),
    volumeUsd: n(s.day_volume_usd),
    fundingHour: n(s.current_funding_rate),
    funding8h: n(s.eight_hour_funding_rate),
    fundingYear: n(s.annualized_funding_rate),
    baseLotsDecimals: n(mk.baseLotsDecimals),
    tickSize: n(mk.tickSize),
    takerFee: n(mk.takerFee),
    makerFee: n(mk.makerFee),
    maxLeverage: n(mk.maxLeverage),
    status: mk.marketStatus || null,
    nextTransition: mk.calendar?.nextMarketTransitionUtc ? Date.parse(mk.calendar.nextMarketTransitionUtc) / 1000 : null,
  };
}

/** Phoenix account of a wallet: { exists, state, subaccounts, whitelisted, inviteCodeUsed, error }. */
export async function loadAccount(wallet) {
  const [st, inv] = await Promise.allSettled([api.perpsUser(wallet, 'state'), api.perpsUser(wallet, 'invite')]);
  const out = { exists: false, state: null, subaccounts: [], whitelisted: null, inviteCodeUsed: null, error: null };
  if (st.status === 'fulfilled') {
    const snap = st.value?.snapshot || {};
    out.state = snap.capabilities?.state || null;
    out.subaccounts = Array.isArray(snap.subaccounts) ? snap.subaccounts : [];
    out.exists = !!out.state && out.state !== 'uninitialized';
  } else if (!isNoAccount(st.reason)) out.error = st.reason?.message || "Can't read Phoenix right now.";
  if (inv.status === 'fulfilled') {
    out.whitelisted = typeof inv.value?.whitelisted === 'boolean' ? inv.value.whitelisted : null;
    out.inviteCodeUsed = inv.value?.invite_code_used || null;
  }
  return out;
}

/** Rows of one user list route, or { none: true } for a wallet Phoenix doesn't know. */
export async function loadList(wallet, what) {
  try {
    const j = await api.perpsUser(wallet, what, { limit: 50 });
    const rows = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.[what]) ? j[what] : Array.isArray(j?.items) ? j.items : [];
    return { rows, none: false, error: null };
  } catch (e) {
    if (isNoAccount(e)) return { rows: [], none: true, error: null };
    return { rows: [], none: false, error: e.message || "Can't read Phoenix right now." };
  }
}

/* ---------- generic tables over Phoenix rows ---------- */

// verified for trades_v2; the rest are picked when present
const PREFER = {
  trades: ['marketSymbol', 'timestamp', 'baseLotsDelta', 'price', 'realizedPnl', 'fees', 'liquidity', 'signature'],
  positions: ['marketSymbol', 'symbol', 'side', 'baseLots', 'size', 'entryPrice', 'markPrice', 'liquidationPrice', 'unrealizedPnl', 'realizedPnl'],
  orders: ['marketSymbol', 'symbol', 'side', 'orderType', 'price', 'baseLots', 'size', 'status', 'timestamp'],
  funding: ['marketSymbol', 'symbol', 'timestamp', 'amount', 'fundingPayment', 'rate'],
  collateral: ['timestamp', 'amount', 'kind', 'type', 'balance', 'signature'],
};

const label = (k) =>
  k
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

function cell(k, v) {
  if (v == null || v === '') return '';
  if (typeof v === 'object') return '';
  const key = k.toLowerCase();
  if (key.includes('signature') && typeof v === 'string' && v.length > 60) return `<a class="link" href="${esc(txUrl(v))}" target="_blank" rel="noopener">${esc(short(v, 4))}</a>`;
  const x = Number(v);
  if ((key.includes('time') || key.endsWith('at')) && Number.isFinite(x) && x > 1e9) return esc(dateTimeET(x > 1e12 ? Math.floor(x / 1000) : x));
  if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) {
    if (key.includes('price')) return esc(price(x));
    if (key.includes('pnl') || key.includes('fee') || key.includes('amount') || key.includes('balance') || key.includes('payment')) return esc(usdc(x));
    return esc(tokens(x));
  }
  return esc(String(v));
}

/** HTML table of Phoenix rows: preferred columns when present, else up to 7 plain fields of the first row. */
export function rowsTable(what, rows) {
  const first = rows[0] || {};
  const scalar = (k) => first[k] == null || typeof first[k] !== 'object';
  let cols = (PREFER[what] || []).filter((k) => k in first);
  if (cols.length < 2) cols = Object.keys(first).filter(scalar).slice(0, 7);
  const head = cols.map((c) => `<th scope="col">${esc(label(c))}</th>`).join('');
  const body = rows.map((r) => `<tr>${cols.map((c) => `<td class="num">${cell(c, r[c])}</td>`).join('')}</tr>`).join('');
  return `<table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export const EMPTY_TEXT = {
  positions: 'No open perps positions.',
  orders: 'No open orders.',
  trades: 'No trades yet.',
  funding: 'No funding payments yet.',
  collateral: 'No collateral moves yet.',
};

/** Renders one list into el: table, honest empty state, or the reason it failed. */
export async function renderList(el, wallet, what, { quiet = false } = {}) {
  if (!quiet) el.innerHTML = `<p class="meta">Loading from Phoenix</p>`;
  const r = await loadList(wallet, what);
  if (r.error) el.innerHTML = `<p class="empty">Phoenix data unavailable: ${esc(r.error)}</p>`;
  else if (r.none) el.innerHTML = `<p class="empty">${esc(NO_ACCOUNT)}</p>`;
  else if (!r.rows.length) el.innerHTML = `<p class="empty">${esc(EMPTY_TEXT[what] || 'Nothing here yet.')}</p>`;
  else el.innerHTML = `<div class="table-wrap">${rowsTable(what, r.rows)}</div><p class="field-note">Read from Phoenix through the desk. Field names are Phoenix's own.</p>`;
}

/** Account status sentence for a wallet. */
export function accountText(acc) {
  if (acc.error) return `Phoenix account unavailable: ${acc.error}`;
  const parts = [acc.exists ? 'Phoenix account active.' : NO_ACCOUNT];
  if (acc.whitelisted === false) parts.push('Phoenix shows this wallet as not whitelisted yet.');
  return parts.join(' ');
}

/** Portfolio > Perps tab. */
export async function renderPerpsTab(el, wallet) {
  if (!wallet) {
    el.innerHTML = `<p class="empty">Connect a wallet to see your perps on Phoenix.</p>`;
    return;
  }
  el.innerHTML = `<p class="meta">Loading from Phoenix</p>`;
  const acc = await loadAccount(wallet);
  if (!acc.exists) {
    el.innerHTML = `<div class="empty"><p>${esc(accountText(acc))}</p><p><a class="link" href="/perps">Open Perps</a></p></div>`;
    return;
  }
  el.innerHTML = `<p class="meta p1-acct">${esc(accountText(acc))}</p>
    <h3 class="p1-sub">Positions</h3><div data-l="positions"></div>
    <h3 class="p1-sub">Open orders</h3><div data-l="orders"></div>
    <p class="field-note"><a class="link" href="/perps">Trade on Perps</a></p>`;
  await Promise.all([renderList(el.querySelector('[data-l="positions"]'), wallet, 'positions'), renderList(el.querySelector('[data-l="orders"]'), wallet, 'orders')]);
}

/** Portfolio > Spot tab. Vita keeps no record of spot swaps, so the tab says so. */
export async function renderSpotTab(el, wallet) {
  let enabled = null;
  try {
    enabled = !!(await api.health())?.spot?.enabled;
  } catch {
    enabled = null;
  }
  const status =
    enabled === false
      ? 'Spot swaps are off on this desk: the server has no Jupiter key.'
      : enabled === null
        ? "Can't reach the desk to check spot swaps right now."
        : 'Spot swaps go through Jupiter and settle straight in your wallet.';
  el.innerHTML = `<div class="empty">
      <p>${esc(status)}</p>
      <p>Vita keeps no record of spot swaps. ${wallet ? 'Your xStock balances are counted in the summary above.' : 'Connect a wallet to see your xStock balances in the summary.'}</p>
      <p><a class="link" href="/spot">Open Spot</a></p>
    </div>`;
}

/** "0.0007% per hour" from a percent-per-hour number (Phoenix stats: annualized = hourly × 8760). */
export const fundingText = (x) => (x == null ? 'not reported' : `${x.toFixed(4)}% per hour`);
