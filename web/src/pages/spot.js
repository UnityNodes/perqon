// Spot (docs/01_ВКЛАДКИ.md §10): USDC <-> xStock through Jupiter Swap V2 behind the desk
// (GET /api/spot/order, POST /api/spot/execute; server/src/jupiter.ts). Jupiter answers without a key
// at a lower rate; if the desk ever turns spot off it answers 503 and the form stays visible but off.
// Units: what a person types and reads for an xStock is token units, raw / 1e8 (the unit Vita
// counts). Wallets show raw × the issuer's multiplier, so a note explains the difference.
// The order and execute response fields used below (inAmount, outAmount, priceImpactPct,
// routePlan[].swapInfo.label, transaction, requestId, status, signature, error) follow
// Jupiter's public docs. /order was checked live without a key on 2026-12-03 (route, requestId, feeBps,
// and error with an empty transaction for a wallet without funds); /execute is NOT VERIFIED.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import { mountShell, shell } from '../lib/shell.js';
import { api, ApiError } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { loadBalances } from '../lib/chain.js';
import { mountChart } from '../lib/chart.js';
import { USDC_MINT } from '../lib/tx.js';
import { b64ToBytes, bytesToB64 } from '../lib/rpc.js';
import { ensureRisk } from '../lib/risk.js';
import { $, $$, toast } from '../lib/ui.js';
import { usdc, price, tokens, multiplier, dateTimeET, now, esc, fromRaw, toRaw } from '../lib/format.js';
import { txUrl } from '../lib/env.js';

mountShell();

const OFF = 'Spot swaps are off on this desk right now.';
const st = { side: 'buy', m: null, enabled: null, bal: null, balErr: null, q: null, qErr: null, qFor: '', busy: false, seq: 0 };

const sym = () => st.m?.symbol || 'xStock';
const inDec = () => (st.side === 'buy' ? 6 : 8);
const outDec = () => (st.side === 'buy' ? 8 : 6);

/* ---------- market ---------- */

const chart = mountChart($('#chart'), { tf: '1h', tfEl: $('#tf') });

shell.onMarket((m) => {
  st.m = m;
  st.q = null;
  st.qErr = null;
  $('#sTitle').textContent = `Spot ${m.symbol}`;
  document.title = `Spot ${m.symbol} | Vita`;
  if (m.perps) {
    chart.setSymbol(m.perpSymbol);
    $('#chartCap').textContent = `Chart: ${m.perpSymbol} perp on Phoenix. The ${m.symbol} price is in the token block below.`;
  } else {
    chart.setSymbol(null);
    $('#chartCap').textContent = `Phoenix lists no ${m.ticker} perp, so there is no chart for ${m.symbol} here.`;
  }
  renderToken();
  update();
  scheduleQuote();
});
shell.onData(() => {
  if (!st.m) return;
  const fresh = shell.marketBySymbol(st.m.symbol);
  if (fresh) st.m = fresh;
  renderToken();
});

function renderToken() {
  const m = st.m;
  if (!m) return;
  const mult = m.multiplier;
  const lines = [
    m.price != null ? `${m.symbol} ${price(m.price)} per token as wallets show it${m.stockPrice != null ? `, ${m.ticker} ${price(m.stockPrice)} per share` : ''}.` : `The ${m.symbol} price is not available from the desk right now.`,
    mult != null ? `1 ${m.symbol} token unit = ${multiplier(mult)} ${m.ticker} of exposure. The multiplier carries the dividends the issuer has paid.` : `The issuer's multiplier for ${m.symbol} is not available from the desk right now.`,
  ];
  const nx = m.nextMultiplier;
  if (nx?.value != null && nx.effectiveAt > now() && nx.value !== mult) lines.push(`Next multiplier ${multiplier(nx.value)} from ${dateTimeET(nx.effectiveAt)}.`);
  else if (mult != null) lines.push('No multiplier change is scheduled.');
  if (m.paused) lines.push(`The issuer has paused ${m.symbol}. Swaps will fail until it resumes.`);
  $('#token').innerHTML = `${lines.map((l) => `<p>${esc(l)}</p>`).join('')}<p><a class="link" href="/earn?market=${encodeURIComponent(m.symbol)}">Sell a call on it</a></p>`;
}

/* ---------- balances ---------- */

async function loadBal() {
  const w = W.address();
  st.bal = null;
  st.balErr = null;
  update();
  if (!w) return;
  try {
    const b = await loadBalances(w);
    if (W.address() === w) st.bal = b;
  } catch {
    st.balErr = "Can't read your balances from Solana right now.";
  }
  update();
}

function heldUnits() {
  if (!st.bal || !st.m) return null;
  return fromRaw(st.bal.tokens.get(st.m.mint)?.raw ?? 0n, 8);
}

/* ---------- ticket ---------- */

$('#sideSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-side]');
  if (!b || b.dataset.side === st.side) return;
  st.side = b.dataset.side;
  $$('#sideSeg [data-side]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.side === st.side)));
  $('#amt').value = '';
  st.q = null;
  st.qErr = null;
  update();
});

function amountRaw() {
  const v = $('#amt').value.trim();
  if (!v) return { raw: null, err: null };
  const raw = toRaw(v, inDec());
  if (raw == null) return { raw: null, err: st.side === 'buy' ? 'Enter USDC with up to 6 decimals.' : `Enter ${sym()} with up to 8 decimals.` };
  if (raw <= 0n) return { raw: null, err: 'Enter an amount above zero.' };
  if (st.bal) {
    const have = st.side === 'buy' ? st.bal.usdc : st.bal.tokens.get(st.m?.mint)?.raw ?? 0n;
    if (raw > have) return { raw, err: st.side === 'buy' ? 'More than the USDC in your wallet.' : `More than the ${sym()} in your wallet.` };
  }
  return { raw, err: null };
}

function update() {
  const m = st.m;
  const off = st.enabled === false;
  $('#amtLbl').textContent = st.side === 'buy' ? 'Pay' : 'Sell';
  $('#amtUnit').textContent = st.side === 'buy' ? 'USDC' : sym();

  // balance in token units, plus the wallet's multiplied figure when the multiplier is not 1
  const w = W.address();
  const units = heldUnits();
  let bal = '';
  if (!w) bal = 'Connect a wallet to see your balance.';
  else if (st.balErr) bal = st.balErr;
  else if (!st.bal) bal = 'Reading your balance';
  else bal = st.side === 'buy' ? `You hold ${usdc(fromRaw(st.bal.usdc, 6), 'down')} USDC.` : `You hold ${tokens(units)} ${sym()}.`;
  $('#bal').textContent = bal;
  const mult = m?.multiplier;
  const showMult = st.side === 'sell' && units > 0 && mult != null && Math.abs(mult - 1) > 1e-9;
  $('#multNote').hidden = !showMult;
  if (showMult) $('#multNote').textContent = `Your wallet shows ${tokens(units * mult)} ${sym()}. It applies the issuer's dividend multiplier (×${mult.toFixed(4)}); Vita counts token units.`;

  const a = amountRaw();
  $('#amtErr').hidden = !a.err;
  $('#amtErr').textContent = a.err || '';
  $('#amtField').classList.toggle('bad', !!a.err);

  // quote
  const q = st.q;
  const rows = [];
  if (q && q.forKey === quoteKey()) {
    const inAmt = fromRaw(q.inAmount, inDec());
    const outAmt = fromRaw(q.outAmount, outDec());
    rows.push(['You get, about', st.side === 'buy' ? `${tokens(outAmt)} ${sym()}` : `${usdc(outAmt, 'down')} USDC`]);
    if (inAmt > 0 && outAmt > 0) {
      const px = st.side === 'buy' ? inAmt / outAmt : outAmt / inAmt;
      rows.push(['Price per token unit', price(px)]);
    }
    rows.push(['Price impact', q.impact != null ? `${(q.impact * 100).toFixed(2)}%` : 'not reported']);
    rows.push(['Jupiter fee', q.feeBps != null ? `${(q.feeBps / 100).toFixed(2)}%` : 'not reported']);
  }
  $('#quote').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="num">${esc(v)}</dd></div>`).join('');
  const fresh = q && q.forKey === quoteKey();
  $('#route').textContent = fresh && q.why && !q.transaction ? `Jupiter: ${q.why}` : fresh && q.route ? `Route: ${q.route}` : st.qErr && !off ? st.qErr : '';

  // button
  const cta = $('#cta');
  let text = st.side === 'buy' ? `Buy ${sym()}` : `Sell ${sym()}`;
  if (q && q.forKey === quoteKey()) {
    const inAmt = fromRaw(q.inAmount, inDec());
    const outAmt = fromRaw(q.outAmount, outDec());
    text = st.side === 'buy' ? `Buy ${tokens(outAmt)} ${sym()} for ${usdc(inAmt, 'up')} USDC` : `Sell ${tokens(inAmt)} ${sym()} for ${usdc(outAmt, 'down')} USDC`;
  }
  if (!w && !off) text = 'Connect a wallet';
  cta.textContent = text;
  cta.disabled = off || st.enabled === null || st.busy || (!!w && (!a.raw || !!a.err || !q || q.forKey !== quoteKey()));
  $('#amt').disabled = off;
  $$('#sideSeg button').forEach((b) => (b.disabled = off));
  const offLine = $('#offLine');
  offLine.hidden = !off && st.enabled !== null;
  offLine.textContent = off ? OFF : st.enabled === null ? "Can't check spot swaps on the desk right now." : '';
}

const quoteKey = () => `${st.side}|${st.m?.mint}|${$('#amt').value.trim()}|${W.address() || ''}`;

let qTimer = 0;
function scheduleQuote() {
  clearTimeout(qTimer);
  const a = amountRaw();
  if (st.enabled === false || !st.m || !a.raw || a.err) {
    update();
    return;
  }
  qTimer = setTimeout(() => fetchQuote(), 400);
}
$('#amt').addEventListener('input', () => {
  st.qErr = null;
  scheduleQuote();
  update();
});

function readOrder(j, forKey) {
  const labels = Array.isArray(j?.routePlan) ? [...new Set(j.routePlan.map((r) => r?.swapInfo?.label).filter(Boolean))] : [];
  const impact = j?.priceImpactPct != null ? Number(j.priceImpactPct) : j?.priceImpact != null ? Number(j.priceImpact) : null;
  return {
    forKey,
    inAmount: BigInt(j?.inAmount ?? 0),
    outAmount: BigInt(j?.outAmount ?? 0),
    impact: Number.isFinite(impact) ? Math.abs(impact) : null,
    feeBps: j?.feeBps != null && Number.isFinite(Number(j.feeBps)) ? Number(j.feeBps) : null,
    route: labels.join(', ') || null,
    transaction: typeof j?.transaction === 'string' && j.transaction ? j.transaction : null,
    requestId: j?.requestId || null,
    // with a taker Jupiter still quotes when it can't build the swap, and says why in error/errorMessage
    why: typeof j?.errorMessage === 'string' && j.errorMessage ? j.errorMessage : typeof j?.error === 'string' && j.error ? j.error : null,
  };
}

async function fetchQuote() {
  const a = amountRaw();
  if (!a.raw || a.err || !st.m) return null;
  const key = quoteKey();
  const seq = ++st.seq;
  const input = st.side === 'buy' ? USDC_MINT : st.m.mint;
  const output = st.side === 'buy' ? st.m.mint : USDC_MINT;
  try {
    const j = await api.spotOrder({ inputMint: input, outputMint: output, amount: a.raw.toString(), taker: W.address() || undefined });
    if (seq !== st.seq) return null;
    st.q = readOrder(j, key);
    st.qErr = null;
  } catch (e) {
    if (seq !== st.seq) return null;
    st.q = null;
    if (e instanceof ApiError && e.status === 503) st.enabled = false;
    else st.qErr = `No quote: ${e.message || "can't reach the desk right now."}`;
  }
  update();
  return st.q;
}

$('#cta').addEventListener('click', async () => {
  const w = W.address();
  if (!w) return shell.connect();
  if (!(await ensureRisk(w))) return;
  st.busy = true;
  update();
  const t = toast({ title: 'Getting a fresh quote' });
  try {
    const q = await fetchQuote();
    if (!q) throw new Error(st.qErr || OFF);
    if (!q.transaction || !q.requestId) throw new Error(q.why ? `Jupiter can't build this swap: ${q.why}` : 'Jupiter returned no transaction to sign. Try again.');
    t.update({ title: `Waiting for ${W.walletName()}` });
    const signed = await W.signTransaction(b64ToBytes(q.transaction));
    t.update({ title: 'Sending' });
    const r = await api.spotExecute({ signedTransaction: bytesToB64(signed), requestId: q.requestId });
    if (r?.status === 'Success' && r.signature) {
      t.update({ title: 'Swap confirmed', kind: 'ok', link: { href: txUrl(r.signature), text: 'View on Solscan' } }).autoClose(12000);
      $('#amt').value = '';
      st.q = null;
      loadBal();
    } else {
      t.update({ title: `Swap failed: ${r?.error || r?.status || 'unknown error'}`, kind: 'fail', link: r?.signature ? { href: txUrl(r.signature), text: 'View on Solscan' } : null });
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 503) {
      st.enabled = false;
      t.close();
    } else if (e?.cancelled) t.update({ title: 'Cancelled in the wallet' }).autoClose(4000);
    else t.update({ title: `Swap failed: ${e.message || 'unknown error'}`, kind: 'fail' });
  } finally {
    st.busy = false;
    update();
  }
});

/* ---------- desk switch ---------- */

async function loadEnabled() {
  try {
    st.enabled = (await api.health())?.spot?.enabled === true;
  } catch {
    st.enabled = null;
  }
  update();
}

W.onWallet(() => {
  st.q = null;
  loadBal();
  scheduleQuote();
});
loadEnabled();
loadBal();
update();
