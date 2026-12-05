// Perpetual (everlasting) capped calls: open one against the desk's perp book, watch funding
// accrue, settle whenever. The quote and its Ed25519 instruction come from the desk; the bytes
// are decoded and checked against what the screen shows before the wallet is asked to sign.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../perpetual.css';
import { mountShell, shell } from '../lib/shell.js';
import { api } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { loadBalances } from '../lib/chain.js';
import { quoteAuth } from '../lib/signin.js';
import { ensureRisk } from '../lib/risk.js';
import { txToast, $ } from '../lib/ui.js';
import { now, esc, usdc, usdc4, price, tokens, fromRaw, toRaw, short } from '../lib/format.js';
import {
  decodePerpQuote, checkPerpQuote, bytesFrom, perpTradeInstructions, sendInstructions, ed25519Data,
  pdas, PERP_QUOTE_SIZE, PERP_KIND,
} from '../lib/tx.js';
import { getAddressEncoder, address } from '@solana/kit';
import { accountUrl, txUrl, NETWORK } from '../lib/env.js';

mountShell();

const LOCK_S = 4; // the last seconds are not enough to sign and land
const addrBytes = (a) => Uint8Array.from(getAddressEncoder().encode(address(a)));
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const st = {
  markets: [],
  market: null,
  bal: null,
  strikeText: '',
  sizeText: '0.05',
  marginText: '5',
  positions: [],
  book: null,
  firm: null, // the live signed open quote
  phase: 'idle',
  timer: 0,
};

const m = () => st.market;
const sym = () => m()?.symbol || 'xStock';
const spot = () => m()?.price ?? null;
const mult = () => m()?.multiplier || 1;
const sizeNum = () => { const r = toRaw(st.sizeText, 8); return r == null ? null : Number(r) / 1e8; };
const strikeNum = () => { const n = Number(st.strikeText); return Number.isFinite(n) && n > 0 ? n : null; };
const marginNum = () => { const n = Number(st.marginText); return Number.isFinite(n) && n > 0 ? n : null; };

/* ----------------------------------------------------------------- data */

async function loadMarketsAndBook() {
  const [markets, book] = await Promise.all([api.markets(), api.perpBook().catch(() => null)]);
  st.markets = markets.filter((x) => x.price != null);
  st.book = book;
  if (!st.market) st.market = st.markets[0] || null;
  else st.market = st.markets.find((x) => x.symbol === st.market.symbol) || st.markets[0] || null;
  if (st.market && !st.strikeText) st.strikeText = String(Math.round(spot()));
  renderMarkets();
  renderTicket();
  renderBook();
}

async function loadMine() {
  const wallet = W.address();
  if (!wallet) { st.positions = []; return renderPositions(); }
  try {
    const j = await api.perpPositions(wallet);
    st.positions = (j.positions || []).filter((p) => p.state === 'Open');
  } catch { st.positions = []; }
  renderPositions();
}

async function loadBal() {
  const wallet = W.address();
  st.bal = wallet ? await loadBalances(wallet).catch(() => null) : null;
}

/* ----------------------------------------------------------------- render */

function renderMarkets() {
  const seg = $('#mkts');
  if (!seg) return;
  seg.innerHTML = st.markets
    .map((x) => `<button type="button" data-sym="${esc(x.symbol)}" aria-pressed="${x === m()}">${esc(x.symbol)}</button>`)
    .join('');
  seg.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      st.market = st.markets.find((x) => x.symbol === b.dataset.sym) || st.market;
      st.strikeText = String(Math.round(spot()));
      resetFlow();
      renderMarkets();
      renderTicket();
    }));
}

/** Local estimate of the up-front reserve (cap = current notional per token): spot × multiplier × size. */
function reserveEstimate() {
  const s = sizeNum();
  return s != null && spot() != null ? spot() * mult() * s : null;
}

function renderTicket() {
  const sub = $('#pSub');
  if (sub) sub.textContent = m() ? `${sym()} · no expiry · you pay funding from margin` : '';
  const sl = $('#spotLine');
  if (sl) sl.innerHTML = m() ? `${esc(sym())} <span class="num">${price(spot())}</span>` : '&nbsp;';
  const strikeInput = $('#strike');
  if (strikeInput && document.activeElement !== strikeInput) strikeInput.value = st.strikeText;
  $('#sizeUnit') && ($('#sizeUnit').textContent = sym());
  // terms: use the firm quote when live, else a local estimate
  const res = st.firm ? st.firm.reserved : reserveEstimate();
  $('#tReserve').textContent = res != null ? usdc(res) : '—';
  $('#tFunding').textContent = st.firm ? usdc4(st.firm.dailyFundingAtOpen) : '—';
  updateCta();
}

function renderBook() {
  const el = $('#bookLine');
  if (!el) return;
  el.textContent = st.book?.exists
    ? `Desk book: ${usdc(st.book.free)} USDC free of ${usdc(st.book.vaultUsdc)}, ${st.book.openCount} open`
    : st.book && st.book.ready === false ? 'Desk perp book is off right now.' : '';
}

function posCard(p) {
  const runway = p.fundingPerDay > 0 ? p.margin / p.fundingPerDay : null;
  return `<div class="perp-pos" data-pos="${esc(p.position)}">
    <div class="perp-pos-head">
      <b>${esc(p.market || 'xStock')} · strike ${price(p.strike)}</b>
      <span class="meta">${tokens(p.size)} ${esc(p.market || '')}</span>
    </div>
    <dl class="perp-pos-grid">
      <div><dt>Margin</dt><dd class="num">${usdc(p.margin)}</dd></div>
      <div><dt>Funding paid</dt><dd class="num">${usdc4(p.fundingPaid)}</dd></div>
      <div><dt>Funding / day</dt><dd class="num">${usdc4(p.fundingPerDay)}</dd></div>
      <div><dt>Value now</dt><dd class="num">${usdc(p.payoutIfSettledNow)}</dd></div>
    </dl>
    <div class="perp-pos-foot">
      <span class="meta">${runway != null ? `funds ~${runway < 1 ? '<1' : Math.floor(runway)} day${runway >= 2 ? 's' : ''} of funding left` : ''}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-settle="${esc(p.position)}">Settle for ${usdc(p.payoutIfSettledNow)}</button>
    </div>
  </div>`;
}

function renderPositions() {
  const el = $('#positions');
  if (!el) return;
  if (!W.address()) { el.innerHTML = '<p class="muted">Connect a wallet to see your positions.</p>'; return; }
  if (!st.positions.length) { el.innerHTML = '<p class="muted">No open perpetual calls yet.</p>'; return; }
  el.innerHTML = st.positions.map(posCard).join('');
  el.querySelectorAll('[data-settle]').forEach((b) => b.addEventListener('click', () => settle(b.dataset.settle, b)));
}

/* ----------------------------------------------------------------- open flow */

function block() {
  const c = shell.core;
  if (c && !c.deployed) return `Not live on ${NETWORK} yet`;
  if (c?.config?.deskPaused) return 'Desk paused';
  if (st.book && st.book.ready === false) return 'Perp desk is off';
  if (!m()) return 'Loading markets';
  if (m().paused) return `${sym()} paused by the issuer`;
  return null;
}

function formError() {
  if (strikeNum() == null) return 'Enter a strike like ' + (spot() ? Math.round(spot()) : 150) + '.';
  if (spot() && Math.abs(strikeNum() / spot() - 1) > 0.5) return 'Strike is too far from the price.';
  const r = toRaw(st.sizeText, 8);
  if (r == null || r <= 0n) return 'Enter a size like 0.05.';
  if (r % 1_000_000n !== 0n) return 'Size goes in steps of 0.01.';
  if (marginNum() == null) return 'Enter the margin in USDC, e.g. 5.';
  if (st.bal && marginNum() > fromRaw(st.bal.usdc, 6)) return `You have ${usdc(fromRaw(st.bal.usdc, 6), 'down')} USDC.`;
  return null;
}

function setCta(html, disabled = false) {
  const b = $('#cta');
  if (!b) return;
  b.innerHTML = html;
  b.disabled = disabled;
}

function updateCta() {
  if (st.phase === 'fetching' || st.phase === 'sending') return;
  if (!W.address()) { st.phase = 'idle'; return setCta('Connect wallet'); }
  const blk = block();
  if (blk) { st.phase = 'idle'; return setCta(esc(blk), true); }
  if (st.phase === 'live' && st.firm) return;
  if (st.phase === 'expired') return setCta('<span>Quote expired</span><span class="count">Get new price</span>');
  const err = formError();
  $('#ctaNote') && ($('#ctaNote').textContent = err || '');
  st.phase = 'idle';
  setCta('Review', !!err);
}

function clearFlow() {
  clearInterval(st.timer);
  st.firm = null;
  if (st.phase !== 'sending') { st.phase = 'idle'; updateCta(); }
}
function resetFlow() { clearInterval(st.timer); st.firm = null; st.phase = 'idle'; renderTicket(); }

function tick() {
  if (!st.firm || st.phase === 'sending') return;
  const left = st.firm.validUntil - now();
  if (left > LOCK_S) { st.phase = 'live'; setCta(`<span>Open for ${usdc(st.firm.dailyFundingAtOpen)}/day funding</span><span class="count">${left}s</span>`); return; }
  if (left > 0) { setCta(`<span>Quote ends</span><span class="count">${left}s</span>`, true); return; }
  clearInterval(st.timer);
  st.phase = 'expired';
  st.firm = null;
  updateCta();
}

async function review() {
  st.phase = 'fetching';
  setCta('Getting a firm price', true);
  const wallet = W.address();
  const body = { wallet, market: sym(), strike: strikeNum(), size: sizeNum() };
  const ask = async (fresh) => api.perpOpenQuote({ ...body, auth: await quoteAuth(wallet, { fresh }) });
  let resp;
  try {
    resp = await ask(false);
  } catch (e) {
    if (e.status !== 401) throw e;
    resp = await ask(true);
  }
  const bytes = bytesFrom(resp.quote, PERP_QUOTE_SIZE);
  const q = checkPerpQuote(decodePerpQuote(bytes), { wallet, kind: PERP_KIND.open, mint: resp.mint, sizeRaw: toRaw(st.sizeText, 8) });
  if (q.validUntil <= now() + LOCK_S) throw new Error('The desk sent a price that already expired. Try again.');
  const sig = bytesFrom(resp.signature, 64);
  const quoter = shell.core?.config?.quoter;
  if (!quoter) throw new Error("Can't read the desk key from the program. Try again.");
  if (resp.quoterPubkey && resp.quoterPubkey !== quoter) throw new Error("The desk signed with a key that isn't the program's quoter. Not sending.");
  if (resp.ed25519IxData && !sameBytes(bytesFrom(resp.ed25519IxData), ed25519Data(addrBytes(quoter), sig, bytes))) throw new Error("The desk's signature data doesn't match the quote. Not sending.");
  if (resp.position && resp.position !== (await pdas.perpPosition(q.quoteId)).address) throw new Error('The desk named a different position account. Not sending.');
  st.firm = { ...resp, bytes, sig, quoter, validUntil: q.validUntil };
  renderTicket();
  clearInterval(st.timer);
  tick();
  st.timer = setInterval(tick, 500);
}

async function open() {
  const firm = st.firm;
  if (!firm || firm.validUntil - now() <= LOCK_S) return;
  const margin = toRaw(st.marginText, 6);
  if (margin == null || margin <= 0n) return;
  clearInterval(st.timer);
  st.phase = 'sending';
  setCta(`Waiting for ${esc(W.walletName())}`, true);
  const t = txToast(W.walletName(), `Open ${sym()} perpetual call`);
  try {
    const user = W.address();
    const { instructions, vitaIndex } = await perpTradeInstructions({ user, quoteBytes: firm.bytes, signature: firm.sig, quoter: firm.quoter, kind: 'open', margin });
    const sig = await sendInstructions({
      payer: user, instructions, sign: W.signTransaction, ticker: sym(),
      layout: { vitaIndex, edIndex: vitaIndex - 1 },
      onStep: (s) => { t.step(s); if (s === 'sending') setCta('Sending', true); },
    });
    st.phase = 'idle';
    st.firm = null;
    done(`Opened. <a href="${accountUrl(firm.position)}" target="_blank" rel="noopener noreferrer">position</a> · <a href="${txUrl(sig)}" target="_blank" rel="noopener noreferrer">transaction</a>`);
    await Promise.all([loadMine(), loadBal(), loadMarketsAndBook()]);
    updateCta();
  } catch (e) {
    t.fail(e);
    clearFlow();
  }
}

async function settle(positionAddr, btn) {
  if (!(await ensureRisk(W.address()))) return;
  const wallet = W.address();
  if (btn) { btn.disabled = true; btn.textContent = 'Getting price'; }
  const t = txToast(W.walletName(), `Settle ${sym()} perpetual call`);
  try {
    const ask = async (fresh) => api.perpSettleQuote({ wallet, position: positionAddr, auth: await quoteAuth(wallet, { fresh }) });
    let resp;
    try { resp = await ask(false); } catch (e) { if (e.status !== 401) throw e; resp = await ask(true); }
    const bytes = bytesFrom(resp.quote, PERP_QUOTE_SIZE);
    const q = checkPerpQuote(decodePerpQuote(bytes), { wallet, kind: PERP_KIND.settle, position: positionAddr });
    if (q.validUntil <= now() + LOCK_S) throw new Error('The desk sent a price that already expired. Try again.');
    const sig = bytesFrom(resp.signature, 64);
    const quoter = shell.core?.config?.quoter;
    if (resp.quoterPubkey && resp.quoterPubkey !== quoter) throw new Error("The desk signed with a key that isn't the program's quoter.");
    if (resp.ed25519IxData && !sameBytes(bytesFrom(resp.ed25519IxData), ed25519Data(addrBytes(quoter), sig, bytes))) throw new Error("The desk's signature data doesn't match the quote.");
    const user = W.address();
    const { instructions, vitaIndex } = await perpTradeInstructions({ user, quoteBytes: bytes, signature: sig, quoter, kind: 'settle' });
    const txSig = await sendInstructions({
      payer: user, instructions, sign: W.signTransaction, ticker: sym(),
      layout: { vitaIndex, edIndex: vitaIndex - 1 }, onStep: (s) => t.step(s),
    });
    done(`Settled for ${usdc(resp.payout)} USDC plus ${usdc(resp.marginBack)} margin back. <a href="${txUrl(txSig)}" target="_blank" rel="noopener noreferrer">transaction</a>`);
    await Promise.all([loadMine(), loadBal(), loadMarketsAndBook()]);
  } catch (e) {
    t.fail(e);
    renderPositions();
  }
}

function done(html) {
  const el = $('#done');
  if (!el) return;
  el.hidden = false;
  el.innerHTML = html;
}

/* ----------------------------------------------------------------- wiring */

function bindInputs() {
  $('#strike')?.addEventListener('input', (e) => { st.strikeText = e.target.value.trim(); clearFlow(); renderTicket(); });
  $('#size')?.addEventListener('input', (e) => { st.sizeText = e.target.value.trim(); clearFlow(); renderTicket(); });
  $('#margin')?.addEventListener('input', (e) => { st.marginText = e.target.value.trim(); updateCta(); });
  $('#cta')?.addEventListener('click', async () => {
    if (st.phase === 'fetching' || st.phase === 'sending') return;
    if (!W.address()) { await shell.connect(); return; }
    if (st.phase === 'live') return open();
    if (formError()) return;
    if (!(await ensureRisk(W.address()))) return;
    try {
      await review();
    } catch (e) {
      clearFlow();
      if (e.declined || e.cancelled) return;
      txToast(W.walletName(), '').fail({ message: e.message || "Can't reach the desk right now." });
    }
  });
}

W.onWallet(async () => {
  resetFlow();
  await Promise.all([loadBal(), loadMine()]);
  updateCta();
});

bindInputs();
loadMarketsAndBook().then(() => { if (W.address()) return Promise.all([loadBal(), loadMine()]); }).then(updateCta);
