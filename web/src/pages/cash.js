// Cash (docs/01_ВКЛАДКИ.md §11): idle USDC in Jupiter Lend Earn. The desk proxies Jupiter's REST API
// (server/src/jupiter.ts): the rate, the wallet's position, and an unsigned deposit or withdrawal
// transaction that the wallet signs and this page sends. Vita takes no fee and holds nothing here.
// NOT VERIFIED: a signed deposit or withdrawal on mainnet (the unsigned transaction was checked).
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import { getTransactionDecoder, getSignatureFromTransaction } from '@solana/kit';
import { mountShell, shell } from '../lib/shell.js';
import { api } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import * as rpc from '../lib/rpc.js';
import { loadBalances } from '../lib/chain.js';
import { $, $$, txToast } from '../lib/ui.js';
import { usdc, dateTimeET, esc, fromRaw, toRaw } from '../lib/format.js';
import { RPC_URL } from '../lib/env.js';

mountShell();

/** Jupiter Lend exists on mainnet only; a local validator has none of its accounts. */
const LOCAL = /\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rate = (x) => (x == null || !isFinite(x) ? '' : `${(x * 100).toFixed(2)}%`);
const big = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const st = { kind: 'deposit', rate: null, rateErr: null, pos: null, posErr: null, bal: null, balErr: null, busy: false };

/* ---------------- rate ---------------- */

function renderRate() {
  const r = st.rate;
  if (!r) {
    $('#apy').textContent = st.rateErr ? 'Not available' : ' ';
    $('#apySub').textContent = st.rateErr || 'Reading the rate from Jupiter';
    return;
  }
  $('#apy').textContent = rate(r.apy);
  $('#apySub').textContent = 'Variable rate a year. It moves with borrowing demand.';
  const free = Number(r.withdrawableUsdc) / 1e6;
  $('#rateKv').innerHTML = [
    ['Lending rate', rate(r.supplyApy)],
    ['Jupiter rewards', rate(r.rewardsApy)],
    ['1 jlUSDC share', `${r.usdcPerShare.toFixed(6)} USDC`],
    ['USDC free to withdraw now', isFinite(free) && free > 0 ? `${big.format(free)} USDC` : 'Not reported'],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`)
    .join('');
  $('#rateSrc').textContent = `From Jupiter Lend, ${dateTimeET(r.asOf)}. Your USDC is lent to Jupiter's borrowers; the rate is not fixed.`;
}

async function loadRate() {
  try {
    st.rate = await api.cash();
    st.rateErr = null;
  } catch (e) {
    st.rateErr = e?.message || "Can't read the rate from Jupiter right now.";
  }
  renderRate();
}

/* ---------------- position and balance ---------------- */

const posUsdc = () => (st.pos ? BigInt(st.pos.usdcRaw || '0') : null);

function renderPos() {
  const el = $('#pos');
  const w = W.address();
  if (!w) return (el.innerHTML = '<div class="empty"><p>Connect a wallet to see your deposit.</p></div>');
  if (st.posErr) return (el.innerHTML = `<div class="empty"><p>${esc(st.posErr)}</p></div>`);
  if (!st.pos) return (el.innerHTML = '<span class="skel" style="display:block;height:44px;margin:16px 12px"></span>');
  const v = posUsdc();
  if (v === 0n) return (el.innerHTML = '<div class="empty"><p>This wallet has no USDC in Jupiter Lend yet.</p></div>');
  const value = fromRaw(v, 6);
  const yearly = st.rate ? value * st.rate.apy : null;
  el.innerHTML = `<table class="t"><thead><tr><th scope="col">Asset</th><th scope="col" class="r">Value now</th><th scope="col" class="r">jlUSDC shares</th><th scope="col" class="r">A year at today's rate</th></tr></thead>
    <tbody><tr><td class="id">USDC</td><td class="r num">${usdc(value, 'down')} USDC</td><td class="r num">${fromRaw(BigInt(st.pos.shares), 6).toFixed(6)}</td>
    <td class="r num">${yearly == null ? '' : `about ${usdc(yearly, 'down')} USDC`}</td></tr></tbody></table>`;
}

async function loadPos() {
  const w = W.address();
  st.pos = null;
  st.posErr = null;
  renderPos();
  if (!w) return;
  try {
    const p = await api.cashPosition(w);
    if (W.address() === w) st.pos = p;
  } catch (e) {
    st.posErr = e?.message || "Can't read your Jupiter Lend position right now.";
  }
  renderPos();
  update();
}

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
    st.balErr = "Can't read your USDC balance from Solana right now.";
  }
  update();
}

/* ---------------- ticket ---------------- */

const have = () => (st.kind === 'deposit' ? (st.bal ? st.bal.usdc : null) : posUsdc());

function amount() {
  const v = $('#amt').value.trim();
  if (!v) return { raw: null, err: null };
  const raw = toRaw(v, 6);
  if (raw == null) return { raw: null, err: 'Enter USDC with up to 6 decimals.' };
  if (raw <= 0n) return { raw: null, err: 'Enter an amount above zero.' };
  const h = have();
  if (h != null && raw > h) return { raw: null, err: st.kind === 'deposit' ? 'More than the USDC in your wallet.' : 'More than you have in Jupiter Lend.' };
  return { raw, err: null };
}

function update() {
  const verb = st.kind === 'deposit' ? 'Deposit' : 'Withdraw';
  $('#amtLbl').textContent = verb;
  const w = W.address();
  const h = have();
  const where = st.kind === 'deposit' ? 'In your wallet' : 'In Jupiter Lend';
  const err = st.kind === 'deposit' ? st.balErr : st.posErr;
  $('#have').innerHTML = !w ? '' : err ? esc(err) : h == null ? 'Reading your balance' : `${where}: <span class="num">${usdc(fromRaw(h, 6), 'down')}</span> USDC${h > 0n ? ' <button type="button" class="link" id="maxBtn">Use all</button>' : ''}`;
  const a = amount();
  const e = $('#amtErr');
  e.hidden = !a.err;
  e.textContent = a.err || '';
  const cta = $('#cta');
  const off = $('#offLine');
  off.hidden = true;
  if (!w) {
    cta.disabled = false;
    cta.textContent = 'Connect wallet';
    return;
  }
  if (LOCAL) {
    cta.disabled = true;
    cta.textContent = verb;
    off.hidden = false;
    off.textContent = 'Cash runs on Solana mainnet. This site is pointed at a local validator, which has no Jupiter Lend.';
    return;
  }
  cta.disabled = st.busy || !a.raw;
  cta.textContent = a.raw ? `${verb} ${usdc(fromRaw(a.raw, 6))} USDC` : verb;
}

$('#kindSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kind]');
  if (!b || b.dataset.kind === st.kind) return;
  st.kind = b.dataset.kind;
  $$('#kindSeg [data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.kind === st.kind)));
  $('#amt').value = '';
  update();
});
$('#amt').addEventListener('input', update);
$('#have').addEventListener('click', (e) => {
  if (!e.target.closest('#maxBtn')) return;
  const h = have();
  if (h != null) $('#amt').value = String(fromRaw(h, 6));
  update();
});

async function confirm(sig, step) {
  for (let i = 0; i < 40; i++) {
    await sleep(1500);
    let s = null;
    try {
      s = await rpc.getSignatureStatus(sig);
    } catch {}
    if (s?.err) throw Object.assign(new Error('The transaction failed on chain.'), { signature: sig });
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
      step('confirmed', sig);
      return sig;
    }
  }
  throw Object.assign(new Error('The transaction did not confirm in time. Check it on Solscan.'), { signature: sig });
}

$('#cta').addEventListener('click', async () => {
  const w = W.address();
  if (!w) return shell.connect();
  const a = amount();
  if (!a.raw || LOCAL) return;
  // Withdrawing everything redeems every share, so no dust is left behind as interest accrues.
  const all = st.kind === 'withdraw' && st.pos && a.raw >= posUsdc();
  const kind = st.kind === 'deposit' ? 'deposit' : all ? 'redeem' : 'withdraw';
  const body = kind === 'redeem' ? { signer: w, shares: st.pos.shares } : { signer: w, amount: a.raw.toString() };
  const t = txToast(W.walletName(), st.kind === 'deposit' ? 'Deposit USDC into Jupiter Lend' : 'Withdraw USDC from Jupiter Lend');
  st.busy = true;
  update();
  try {
    t.step('check');
    const built = await api.cashBuild(kind, body);
    if (!built?.transaction) throw new Error(built?.error || 'Jupiter did not return a transaction.');
    t.step('wallet');
    const signed = await W.signTransaction(rpc.b64ToBytes(built.transaction));
    const sig = getSignatureFromTransaction(getTransactionDecoder().decode(signed));
    t.step('sending', sig);
    await rpc.sendRaw(rpc.bytesToB64(signed));
    await confirm(sig, t.step);
    $('#amt').value = '';
  } catch (e) {
    t.fail(e);
  } finally {
    st.busy = false;
    loadPos();
    loadBal();
  }
});

W.onWallet(() => {
  loadPos();
  loadBal();
});

loadRate();
loadPos();
loadBal();
setInterval(loadRate, 120_000);
