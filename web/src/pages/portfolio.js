// Portfolio: needs action, summary, holdings tabs with Close / Exercise / Collect / Settle,
// and history (docs/01_ВКЛАДКИ.md, Portfolio). Positions are read from the chain; model
// values and event signatures come from the desk when it answers.
import '../tokens.css';
import '../components.css';
import '../app.css';
import { mountShell, shell, iconHTML } from '../lib/shell.js';
import { api } from '../lib/api.js';
import { renderPerpsTab, renderSpotTab } from '../lib/perps.js';
import '../p1.css';
import * as W from '../lib/wallet.js';
import { loadCore, loadPositions, loadBalances, loadMember, loadEpochs } from '../lib/chain.js';
import { memberView } from '../lib/accounts.js';
import { quoteFlow } from '../lib/quote.js';
import { exerciseIx, collectIx, settleIx, createAtaIdempotentIx, sendInstructions, quoteFee, USDC_MINT, PROGRAMS, ACTION } from '../lib/tx.js';
import * as P from '../lib/positions.js';
import { ensureRisk } from '../lib/risk.js';
import { calendarLink } from '../lib/ics.js';
import { $, $$, txToast, reducedMotion } from '../lib/ui.js';
import { usdc, signedUsdc, tokens, multiplier, left, dateET, timeET, now, esc, fromRaw, short } from '../lib/format.js';
import { accountUrl, txUrl } from '../lib/env.js';

mountShell();

const st = { tab: 'options', positions: null, posErr: false, enrich: new Map(), bal: null, member: undefined, memberEpoch: null, cash: undefined };
const cfg = () => shell.core?.config;
const mk = (p) => shell.marketByMint(p.mint);
const symOf = (p) => P.sym(p, mk(p));

/* Close buttons that hold a firm quote. While one is counting down, the lists are not
   re-rendered, so the button the user is about to press stays where it is. */
const flows = new Map(); // button -> { flow, created, active, expiredAt }
function pruneFlows() {
  const t = Date.now();
  for (const [b, f] of flows) {
    const ph = f.flow.phase;
    if (ph !== 'idle') f.active = true;
    if (ph === 'expired') f.expiredAt = f.expiredAt || t;
    else f.expiredAt = 0;
    // 'idle' before the first quote can mean the risk note is still open, so give it time
    const idleDone = ph === 'idle' && (f.active || t - f.created > 120000);
    if (!b.isConnected || idleDone || (ph === 'expired' && t - f.expiredAt > 30000)) {
      f.flow.reset();
      flows.delete(b);
    }
  }
  return flows.size > 0;
}
const holding = () => pruneFlows();

/* ---------------- summary ---------------- */

function stat(k, v, src) {
  const val = v == null ? '<span class="meta">—</span>' : `${usdc(v)} <span class="unit">USDC</span>`;
  return `<div class="stat" title="${esc(src)}"><div class="k">${k}</div><div class="v num">${val}</div></div>`;
}

function xstockValue() {
  if (!st.bal) return null;
  let x = 0;
  for (const [mint, t] of st.bal.tokens) {
    const m = shell.marketByMint(mint);
    if (!m || t.raw === 0n) continue;
    if (m.tokenPrice == null) return null;
    x += fromRaw(t.raw, 8) * m.tokenPrice; // token units x price of 1.0 token unit
  }
  return x;
}

/** The desk's model value of a live option from the user's side: + when the user holds it, − when the user wrote it. */
function sideValue(p) {
  const e = st.enrich.get(p.address);
  if (!e || e.modelValue == null) return null;
  return p.userHolds ? e.modelValue : -e.modelValue;
}

function summary() {
  const el = $('#summary');
  if (!W.address()) {
    el.innerHTML = '<p class="muted">Connect a wallet to see your positions.</p>';
    return;
  }
  const vals = [];
  const out = [];
  const add = (k, v, src) => {
    out.push(stat(k, v, src));
    vals.push(v);
  };
  add('USDC', st.bal ? fromRaw(st.bal.usdc, 6) : null, 'USDC in your wallet, read from Solana');
  add('xStocks', xstockValue(), 'Your xStocks in token units times the Jupiter price of one token unit');
  const live = (st.positions || []).filter(P.isLive);
  const mv = live.map((p) => sideValue(p)).filter((v) => v != null);
  add('Options', !st.positions ? null : live.length === 0 ? 0 : mv.length === live.length ? mv.reduce((a, c) => a + Number(c), 0) : null, 'Model value from the desk bot, from your side of each option');
  const v = st.member && shell.core?.pool ? memberView(st.member, shell.core.pool, st.memberEpoch) : null;
  add('Pool', v ? fromRaw(v.valueAtLastRoll + v.pendingDeposit + v.claimable, 6) : st.member === null ? 0 : null, 'Pool shares at the last roll share price, plus pending and claimable USDC');
  out.push(`<div class="stat" title="Phoenix account values are not added to the total: their response shape is not verified"><div class="k">Perps</div><div class="v meta">See the Perps tab</div></div>`);
  add('Cash', st.cash ? fromRaw(BigInt(st.cash.usdcRaw || '0'), 6) : null, 'USDC this wallet has in Jupiter Lend, read from Jupiter through the desk');
  const known = vals.filter((x) => x != null);
  const total = known.reduce((a, c) => a + c, 0);
  out.push(
    `<div class="stat" title="Sum of the rows above that loaded. Wallet balances are on chain, options are model values."><div class="k">Total, mixed sources</div><div class="v num">${known.length ? `${usdc(total)} <span class="unit">USDC</span>` : '<span class="meta">—</span>'}</div>${known.length < vals.length ? '<div class="s">Some rows did not load</div>' : ''}</div>`,
  );
  el.innerHTML = out.join('');
}

/* ---------------- needs action ---------------- */

function cardText(p) {
  const t = now();
  const s = symOf(p);
  const name = P.title(p, mk(p)).slice(s.length + 1); // "$165 Call"
  const sz = `${tokens(P.sizeTokens(p))} ${s}`;
  const itm = st.enrich.get(p.address)?.itmPct ?? P.itmPct(p, mk(p)?.tokenPrice);
  const itmTxt = itm == null ? '' : itm >= 0 ? ` In the money by ${itm.toFixed(1)}%.` : ` Out of the money by ${Math.abs(itm).toFixed(1)}%.`;
  const we = P.windowEnd(p, cfg());
  const win = cfg()?.exerciseWindowS ?? 3600;
  const closeBy = timeET(p.expiryTs - (cfg()?.closeCutoffS ?? 900));
  if (p.state === 1) return `Your ${name} on ${s} (${sz}) was exercised. Settle delivers ${P.proceeds(p, mk(p))} to your wallet.`;
  if (t > we) {
    return p.userHolds
      ? `Your ${name} on ${s} expired without exercise. Collect closes it and returns the collateral to the pool.`
      : `The ${name} you sold on ${s} expired without exercise. Collect returns your ${p.isCall ? sz : `${usdc(P.strikeTotal(p))} USDC`}.`;
  }
  if (t >= p.expiryTs) {
    const rest = we === Infinity ? 'the window stays open while the issuer pause lasts' : `${left(we - t)} left`;
    return p.userHolds
      ? `Exercise window is open for your ${name} on ${s}: ${rest}.${itmTxt} Exercise to ${P.exerciseTerms(p, mk(p))}, or it expires worthless.`
      : `The ${name} you sold on ${s} is in its exercise window: ${rest}.${itmTxt} The desk exercises it if it is at least 0.5% in the money.`;
  }
  return p.userHolds
    ? `Your ${name} on ${s} (${sz}) expires today.${itmTxt} Close by ${closeBy}, or exercise from ${timeET(p.expiryTs)} to ${timeET(p.expiryTs + win)}: ${P.exerciseTerms(p, mk(p))}.`
    : `The ${name} you sold on ${s} (${sz}) expires today at ${timeET(p.expiryTs)}.${itmTxt} Close by ${closeBy} to keep your ${p.isCall ? s : 'USDC'}.`;
}

function actionButtons(p, { calendar } = {}) {
  const label = { close: 'Close', exercise: 'Exercise', collect: 'Collect', settle: 'Settle' };
  const out = P.actions(p, cfg()).map(
    (x) => `<button type="button" class="btn ${x === 'exercise' ? 'btn-primary' : 'btn-secondary'} btn-sm" data-act="${x}" data-p="${p.address}">${label[x]}</button>`,
  );
  if (calendar && p.state === 0 && now() < p.expiryTs) out.push(calendarLink({ expiryTs: p.expiryTs, windowS: cfg()?.exerciseWindowS ?? 3600, what: P.title(p, mk(p)) }));
  return out.join('');
}

function needList() {
  if (!st.positions) return [];
  const t = now();
  const list = P.needsAction(st.positions, cfg());
  // sellers see their own options that expire today too
  for (const p of st.positions) if (p.state === 0 && !p.userHolds && t < p.expiryTs && P.status(p, cfg()).label === 'Expiring today' && !list.includes(p)) list.push(p);
  return list;
}

function renderNeeds() {
  const list = needList();
  $('#naSection').hidden = !list.length;
  $('#na').innerHTML = list
    .map((p) => `<article class="na-card" data-card="${p.address}"><p>${esc(cardText(p))}</p><div class="row">${actionButtons(p, { calendar: true })}</div><div class="delivery-slot"></div></article>`)
    .join('');
}

/* ---------------- panes ---------------- */

function pill(p) {
  const s = P.status(p, cfg(), mk(p));
  return `<span class="pill ${s.tone}"><span>${esc(s.label)}</span>${s.sub ? `<span class="sub">${esc(s.sub)}</span>` : ''}</span>`;
}

const loadingRow = (h) => `<span class="skel" style="display:block;height:${h}px;margin-top:16px"></span>`;
const emptyState = (text, link) => `<div class="empty"><p>${text}</p>${link || ''}</div>`;

function optionsPane() {
  if (!W.address()) return emptyState('Connect a wallet to see your options.');
  if (st.posErr) return emptyState("Can't read positions from Solana right now.");
  if (!st.positions) return loadingRow(120);
  const live = st.positions.filter(P.isLive);
  if (!live.length) return emptyState('No positions yet. Sell your first covered call.', '<a class="btn btn-primary" href="/earn">Go to Earn</a>');
  const rows = live.map((p) => {
    const prem = p.userHolds ? -fromRaw(p.premium, 6) : fromRaw(p.premium - p.fee, 6);
    const vault = p.isCall ? p.tokenVault : p.usdcVault;
    const mv = sideValue(p);
    const cd = p.state === 0 && now() < p.expiryTs ? `<span class="meta">${esc(left(p.expiryTs - now()))}</span>` : '';
    return `<tr data-row="${p.address}">
      <td class="id">${esc(P.title(p, mk(p)))}, ${P.verb(p)}</td>
      <td class="r num">${tokens(P.sizeTokens(p))} ${esc(symOf(p))}</td>
      <td><span title="${esc(timeET(p.expiryTs))}">${esc(dateET(p.expiryTs))}</span> ${cd}</td>
      <td>${pill(p)}</td>
      <td class="r num${prem > 0 ? ' pos' : ''}">${signedUsdc(prem)}</td>
      <td><a class="addr" href="${accountUrl(vault)}" target="_blank" rel="noopener">${esc(short(vault))}</a></td>
      <td class="r num">${mv == null ? '<span class="meta">—</span>' : signedUsdc(Number(mv))}</td>
      <td><div class="actions-cell">${actionButtons(p)}</div></td></tr>`;
  });
  return `<table class="t"><thead><tr><th scope="col">Position</th><th scope="col" class="r">Size</th><th scope="col">Expiry</th><th scope="col">Status</th><th scope="col" class="r">Premium</th><th scope="col">Vault</th><th scope="col" class="r">Value now (model)</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function spotPane() {
  if (!W.address()) return emptyState('Connect a wallet to see your xStocks.');
  if (!st.bal) return loadingRow(80);
  const rows = [...st.bal.tokens].map(([mint, t]) => ({ raw: t.raw, m: shell.marketByMint(mint) })).filter((r) => r.m && r.raw > 0n);
  if (!rows.length) return emptyState("You don't hold any xStocks that Vita lists.", '<a class="btn btn-secondary" href="/spot">Spot</a>');
  const body = rows
    .map((r) => {
      const raw = fromRaw(r.raw, 8);
      const mult = r.m.multiplier;
      return `<tr><td class="id">${iconHTML(r.m.symbol)}${esc(r.m.symbol)}</td><td class="r num">${tokens(raw)}</td>
      <td class="r num">${mult == null ? '<span class="meta">Multiplier not read</span>' : `${tokens(raw * mult)} <span class="meta">×${mult.toFixed(4)}</span>`}</td>
      <td class="r num">${r.m.tokenPrice == null ? '<span class="meta">No price</span>' : `${usdc(raw * r.m.tokenPrice)} USDC`}</td>
      <td><div class="actions-cell"><a class="btn btn-secondary btn-sm" href="/earn?market=${encodeURIComponent(r.m.symbol)}&amp;kind=call">Sell a call</a></div></td></tr>`;
    })
    .join('');
  return `<table class="t"><thead><tr><th scope="col">Token</th><th scope="col" class="r">Token units</th><th scope="col" class="r">Wallet shows</th><th scope="col" class="r">Value</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${body}</tbody></table>
    <p class="field-note">Vita counts token units. Wallets multiply them by the issuer's dividend multiplier, so they show a slightly larger amount for the same tokens.</p>
    <div id="spotStatus" class="spot-status"></div>`;
}

function poolPane() {
  if (!W.address()) return emptyState('Connect a wallet to see your pool share.');
  if (st.member === undefined) return loadingRow(60);
  const v = st.member && shell.core?.pool ? memberView(st.member, shell.core.pool, st.memberEpoch) : null;
  if (!v) return emptyState('No pool deposit yet.', '<a class="btn btn-secondary" href="/pool">Go to the pool</a>');
  return `<table class="t"><thead><tr><th scope="col" class="r">Shares</th><th scope="col" class="r">Value at last roll</th><th scope="col" class="r">Pending deposit</th><th scope="col" class="r">Pending withdrawal</th><th scope="col" class="r">Claimable</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>
    <tr><td class="r num id">${tokens(fromRaw(v.shares, 6))}</td><td class="r num">${usdc(fromRaw(v.valueAtLastRoll, 6), 'down')} USDC</td><td class="r num">${usdc(fromRaw(v.pendingDeposit, 6))} USDC</td>
    <td class="r num">${tokens(fromRaw(v.pendingWithdrawShares, 6))} shares</td><td class="r num">${usdc(fromRaw(v.claimable, 6), 'down')} USDC</td>
    <td><div class="actions-cell"><a class="btn btn-secondary btn-sm" href="/pool">${v.claimable > 0n ? 'Claim' : 'Withdraw'}</a></div></td></tr></tbody></table>`;
}

function historyRows() {
  const out = [];
  for (const p of st.positions || []) {
    const name = P.title(p, mk(p));
    // signatures come from the desk's indexer (GET /api/positions tx); times from the position account
    const tx = st.enrich.get(p.address)?.tx || {};
    const kind = p.isCall ? 'call' : 'put';
    out.push({ ts: p.openedTs, what: p.userHolds ? `Bought a ${kind}` : `Sold a ${kind}`, name, usd: p.userHolds ? -fromRaw(p.premium, 6) : fromRaw(p.premium - p.fee, 6), sig: tx.fill, addr: p.address });
    if (p.exercisedTs > 0) out.push({ ts: p.exercisedTs, what: 'Exercised', name, usd: null, sig: tx.exercise, addr: p.address });
    const end = { 2: ['Settled', tx.settle], 3: ['Expired, collateral returned', tx.collect], 4: ['Closed early', tx.close] }[p.state];
    if (p.closedTs > 0 && end) out.push({ ts: p.closedTs, what: end[0], name, usd: null, sig: end[1], addr: p.address });
  }
  return out.filter((r) => r.ts > 0).sort((a, b) => b.ts - a.ts);
}

function historyPane() {
  if (!W.address()) return emptyState('Connect a wallet to see your history.');
  if (st.posErr) return emptyState("Can't read positions from Solana right now.");
  if (!st.positions) return loadingRow(80);
  const rows = historyRows();
  if (!rows.length) return emptyState('No activity yet.');
  const body = rows
    .map(
      (r) => `<tr><td class="num">${esc(dateET(r.ts))}, ${esc(timeET(r.ts))}</td><td class="id">${esc(r.what)}</td><td>${esc(r.name)}</td>
      <td class="r num${r.usd > 0 ? ' pos' : ''}">${r.usd == null ? '<span class="meta">—</span>' : signedUsdc(r.usd)}</td>
      <td>${r.sig ? `<a class="link" href="${txUrl(r.sig)}" target="_blank" rel="noopener">View on Solscan</a>` : `<a class="link" href="${accountUrl(r.addr)}" target="_blank" rel="noopener">Position on Solscan</a>`}</td></tr>`,
    )
    .join('');
  return `<table class="t"><thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Option</th><th scope="col" class="r">USDC</th><th scope="col">Transaction</th></tr></thead><tbody>${body}</tbody></table>
    ${st.enrich.size ? '' : '<p class="field-note">Times come from the position accounts. Transaction links appear when the desk server answers.</p>'}`;
}

function cashPane() {
  if (!W.address()) return emptyState('Connect a wallet to see your Cash.');
  if (st.cash === undefined) return loadingRow(44);
  if (st.cash === null) return emptyState("Can't read Jupiter Lend through the desk right now.");
  const raw = BigInt(st.cash.usdcRaw || '0');
  if (raw === 0n) return emptyState('No USDC in Jupiter Lend from this wallet.', '<a class="btn btn-secondary" href="/cash">Go to Cash</a>');
  return `<table class="t"><thead><tr><th scope="col">Asset</th><th scope="col" class="r">Value now</th><th scope="col" class="r">jlUSDC shares</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody><tr><td class="id">USDC in Jupiter Lend</td><td class="r num">${usdc(fromRaw(raw, 6), 'down')} USDC</td><td class="r num">${fromRaw(BigInt(st.cash.shares || '0'), 6).toFixed(6)}</td>
    <td><div class="actions-cell"><a class="btn btn-secondary btn-sm" href="/cash">Withdraw</a></div></td></tr></tbody></table>`;
}

let spotHtml = '';
function renderPane() {
  const pane = $('#pane');
  pane.setAttribute('aria-labelledby', `tab-${st.tab}`);
  if (st.tab === 'perps') {
    // Phoenix account through the desk (lib/perps.js); renders its own loading and empty states
    if (!W.address()) pane.innerHTML = emptyState('Connect a wallet to see your perps on Phoenix.');
    else if (pane.dataset.perpsFor !== W.address()) {
      pane.dataset.perpsFor = W.address();
      pane.innerHTML = loadingRow(80);
      renderPerpsTab(pane, W.address()).catch(() => (pane.innerHTML = emptyState("Can't read Phoenix through the desk right now.")));
    }
    return;
  }
  delete pane.dataset.perpsFor;
  pane.innerHTML =
    st.tab === 'options' ? optionsPane()
    : st.tab === 'spot' ? spotPane()
    : st.tab === 'pool' ? poolPane()
    : st.tab === 'history' ? historyPane()
    : cashPane();
  const ss = $('#spotStatus');
  if (ss && W.address()) {
    // the spot status is one GET /api/health per page view, not one per refresh
    if (spotHtml) ss.innerHTML = spotHtml;
    else renderSpotTab(ss, W.address()).then(() => (spotHtml = ss.innerHTML), () => {});
  }
}

function render() {
  const c = shell.core;
  $('#pageNote').innerHTML = c && !c.deployed ? `<div class="banner"><span>The Vita program isn't live on mainnet yet, so there are no positions to show.</span></div>` : '';
  summary();
  if (holding()) return;
  renderNeeds();
  renderPane();
}

/* ---------------- data ---------------- */

let loadSeq = 0;
async function load() {
  const a = W.address();
  const seq = ++loadSeq;
  if (!a) {
    Object.assign(st, { positions: null, posErr: false, bal: null, member: undefined, memberEpoch: null, enrich: new Map(), cash: undefined });
    render();
    return;
  }
  const core = await loadCore().catch(() => null);
  const [pos, bal, mem, enr, cash] = await Promise.allSettled([loadPositions(a), loadBalances(a), loadMember(a), api.positions(a), api.cashPosition(a)]);
  if (seq !== loadSeq) return;
  st.posErr = pos.status === 'rejected';
  st.positions = pos.status === 'fulfilled' ? pos.value : null;
  st.bal = bal.status === 'fulfilled' ? bal.value : null;
  st.member = mem.status === 'fulfilled' ? mem.value : undefined;
  st.cash = cash.status === 'fulfilled' ? cash.value : null;
  st.memberEpoch = null;
  if (st.member && core?.pool && st.member.pendingEpoch < core.pool.epoch) {
    st.memberEpoch = (await loadEpochs(st.member.pendingEpoch, st.member.pendingEpoch).catch(() => []))[0] || null;
  }
  st.enrich = new Map();
  if (enr.status === 'fulfilled') for (const e of enr.value) if (e?.position) st.enrich.set(e.position, e);
  render();
}

/* ---------------- actions ---------------- */

/** The token chip slides from the vault to the wallet over 700 ms, after confirmation. */
function animateDelivery(slot, p, text, toUser) {
  if (!slot) return Promise.resolve();
  const vault = p.isCall ? p.tokenVault : p.usdcVault;
  slot.innerHTML = `<div class="delivery" role="status"><span class="end">Vault ${esc(short(vault, 3))}</span><span class="chip-tok">${esc(text)}</span><span class="end">${toUser ? 'Your wallet' : 'Vita pool'}</span></div>`;
  if (reducedMotion()) return new Promise((r) => setTimeout(r, 400));
  const chip = slot.querySelector('.chip-tok');
  const dist = Math.max(0, slot.querySelector('.delivery').clientWidth - chip.offsetWidth);
  return new Promise((res) => {
    requestAnimationFrame(() => {
      chip.style.transform = `translateX(${dist}px)`;
      setTimeout(res, 760);
    });
  });
}

async function runAction(kind, p, btn) {
  const a = W.address();
  if (!a) return shell.connect();
  if (!(await ensureRisk(a))) return;
  const verbs = { exercise: 'Exercise', collect: 'Collect', settle: 'Settle' };
  const t = txToast(W.walletName(), `${verbs[kind]} ${P.title(p, mk(p))}`);
  btn.disabled = true;
  try {
    const instructions = [];
    if (kind === 'exercise') {
      instructions.push(await createAtaIdempotentIx({ payer: a, owner: a, mint: USDC_MINT, tokenProgram: PROGRAMS.token }));
      instructions.push(await createAtaIdempotentIx({ payer: a, owner: a, mint: p.mint, tokenProgram: PROGRAMS.token2022 }));
      instructions.push(await exerciseIx({ signer: a, position: p }));
    } else if (kind === 'collect') instructions.push(await collectIx({ caller: a, position: p }));
    else instructions.push(await settleIx({ caller: a, position: p }));
    await sendInstructions({ payer: a, instructions, sign: W.signTransaction, onStep: t.step, ticker: symOf(p), layout: { vitaIndex: instructions.length - 1 } });
    const slot = btn.closest('[data-card]')?.querySelector('.delivery-slot');
    if (kind === 'exercise' || kind === 'settle') await animateDelivery(slot, p, P.proceeds(p, mk(p)), true);
    if (kind === 'collect') await animateDelivery(slot, p, p.isCall ? `${tokens(P.sizeTokens(p))} ${symOf(p)}` : `${usdc(P.strikeTotal(p))} USDC`, !p.userHolds);
  } catch (e) {
    t.fail(e);
    btn.disabled = false;
  }
  setTimeout(load, 800);
}

function startClose(p, btn) {
  const holds = p.userHolds;
  const feeBps = () => cfg()?.feeBps ?? null;
  const flow = quoteFlow({
    button: btn,
    kind: 'close',
    ticker: () => symOf(p),
    idle: () => ({ text: 'Close' }),
    // the desk reads strike, size and expiry from the position account itself (server/src/quotes.ts closeQuote)
    request: () => ({ market: mk(p)?.symbol, action: 'close', position: p.address }),
    expect: () => ({ action: ACTION.Close, mint: p.mint, sizeRaw: p.sizeRaw, position: p.address }),
    // the user who bought gets the premium minus the fee; the user who sold pays it back
    label: (q) => (holds ? (feeBps() == null ? 'Close' : `Close for ${usdc(fromRaw(q.premium - quoteFee(q.premium, feeBps()), 6), 'down')} USDC`) : `Close, pay ${usdc(fromRaw(q.premium, 6), 'up')} USDC`),
    what: () => `Close ${P.title(p, mk(p))}`,
    onDone: () => {
      flows.delete(btn);
      setTimeout(load, 800);
    },
  });
  flows.set(btn, { flow, created: Date.now(), active: false, expiredAt: 0 });
  flow.start();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || flows.has(b) || b.disabled) return;
  const p = (st.positions || []).find((x) => x.address === b.dataset.p);
  if (!p) return;
  if (b.dataset.act === 'close') startClose(p, b);
  else runAction(b.dataset.act, p, b);
});

/* ---------------- tabs ---------------- */

const tabs = $$('[role="tab"]');
function selectTab(name, focus) {
  st.tab = name;
  tabs.forEach((t) => {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    if (on && focus) t.focus();
  });
  // a live close quote in the old tab is dropped; the desk signs a new one on request
  for (const [b, f] of flows) {
    if (!$('#pane').contains(b)) continue;
    f.flow.reset();
    flows.delete(b);
  }
  renderPane();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t.dataset.tab));
  t.addEventListener('keydown', (e) => {
    const n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (e.key === 'Home') selectTab(tabs[0].dataset.tab, true);
    else if (e.key === 'End') selectTab(tabs[tabs.length - 1].dataset.tab, true);
    else if (n) selectTab(tabs[(i + n + tabs.length) % tabs.length].dataset.tab, true);
  });
});

shell.onData(render);
W.onWallet(load);
load();
setInterval(() => document.visibilityState === 'visible' && !holding() && load(), 20000);
setInterval(() => document.visibilityState === 'visible' && render(), 30000);
