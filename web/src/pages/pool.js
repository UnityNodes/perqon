// Pool: weekly epochs, NAV, risk used, deposit / withdraw / claim (docs/01_ВКЛАДКИ.md §4, docs/03_ПУЛ.md).
import '../tokens.css';
import '../components.css';
import '../app.css';
import { mountShell, shell } from '../lib/shell.js';
import { api } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { loadCore, loadMember, loadEpochs, loadAllMarkets, loadBalances } from '../lib/chain.js';
import { getAccounts } from '../lib/rpc.js';
import { memberView } from '../lib/accounts.js';
import { poolDepositIx, poolRequestWithdrawIx, poolClaimIx, epochRecordFor, createAtaIdempotentIx, sendInstructions, USDC_MINT, PROGRAMS } from '../lib/tx.js';
import { ensureRisk } from '../lib/risk.js';
import { $, $$, txToast, reducedMotion } from '../lib/ui.js';
import { usdc, usdc4, signedUsdc, tokens, pct, share, dateET, timeET, dateTimeET, now, esc, fromRaw, toRaw } from '../lib/format.js';

mountShell();
shell.setMetric('', '');

const st = { mode: 'deposit', amtText: '', core: null, member: null, memberEpoch: null, epochs: null, markets: null, inventory: new Map(), est: null, estErr: false, bal: null, busy: false, rpcErr: false };

const pool = () => st.core?.pool;
const cfg = () => st.core?.config;
const u6 = (x) => fromRaw(x ?? 0n, 6);
const view = () => (st.member && pool() ? memberView(st.member, pool(), st.memberEpoch) : null);
const rolling = () => !!(pool() && now() >= pool().epochEndTs);

/* ---------------- limits ---------------- */

function rooms() {
  const p = pool(), c = cfg();
  if (!p || !c) return null;
  const capByJunior = BigInt(c.seniorRatio) * p.juniorNav;
  const cap = c.seniorCapTotal < capByJunior ? c.seniorCapTotal : capByJunior;
  const used = p.seniorNav + p.pendingUsdc;
  const poolRoom = cap > used ? cap - used : 0n;
  const v = view();
  const mine = (v ? v.valueAtLastRoll + v.pendingDeposit : 0n);
  const walletRoom = c.seniorCapWallet > mine ? c.seniorCapWallet - mine : 0n;
  return { poolRoom, walletRoom, walletCap: c.seniorCapWallet };
}

function amountError() {
  const raw = toRaw(st.amtText, 6);
  if (!st.amtText) return null;
  if (raw == null || raw <= 0n) return st.mode === 'deposit' ? 'Enter an amount like 50.00.' : 'Enter a number of shares.';
  if (st.mode === 'deposit') {
    const r = rooms();
    if (st.bal && raw > st.bal.usdc) return `You have ${usdc(u6(st.bal.usdc), 'down')} USDC.`;
    if (r && r.poolRoom === 0n) return 'Pool is full for this epoch. Room opens at the next roll.';
    if (r && raw > r.walletRoom) return `Your limit is ${usdc(u6(r.walletCap))} USDC while the program is unaudited.`;
    if (r && raw > r.poolRoom) return `The pool has room for ${usdc(u6(r.poolRoom), 'down')} USDC more this epoch.`;
  } else {
    const v = view();
    const have = v ? v.shares : 0n;
    if (raw > have) return `You have ${tokens(u6(have))} shares.`;
  }
  return null;
}

/* ---------------- rendering ---------------- */

function renderHead() {
  const p = pool();
  const note = $('#pageNote');
  if (st.rpcErr && !st.core) {
    note.innerHTML = `<div class="banner"><span>Can't reach Solana right now. The pool's numbers load from the chain.</span></div>`;
  } else if (st.core && !st.core.deployed) {
    note.innerHTML = `<div class="banner"><span>The Vita program isn't live on mainnet yet. The pool opens when it is deployed.</span></div>`;
  } else if (rolling()) {
    note.innerHTML = `<div class="banner"><span>Rolling epoch ${p.epoch}. Deposits and withdrawals open in a few minutes.</span></div>`;
  } else note.innerHTML = '';
  if (p) {
    $('#epochLine').textContent = `Epoch ${p.epoch} runs to ${dateTimeET(p.epochEndTs)}.`;
    shell.setMetric('Epoch', String(p.epoch));
  }
}

function stat(k, v, unit, sub) {
  return `<div class="stat"><div class="k">${k}</div><div class="v num">${v}${unit ? ` <span class="unit">${unit}</span>` : ''}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
}

function renderStats() {
  const p = pool();
  const el = $('#stats');
  if (!p) {
    el.innerHTML = st.core ? '' : [1, 2, 3].map(() => '<span class="skel" style="width:160px;height:48px"></span>').join('');
    return;
  }
  const sp = p.sharePriceE12 > 0n ? Number(p.sharePriceE12) / 1e12 : null;
  el.innerHTML = [
    stat('NAV per share', sp == null ? '—' : usdc4(sp), sp == null ? '' : 'USDC'),
    stat('Pool NAV', usdc(u6(p.navStart)), 'USDC', 'at the last roll'),
    stat('Team first-loss', usdc(u6(p.juniorNav)), 'USDC', 'junior tranche'),
    stat('Open positions', String(p.openPositions), '', `${p.totalPositions} in total`),
  ].join('');
  $('#firstLoss').innerHTML = `Losses hit the team's ${esc(usdc(u6(p.juniorNav)))} USDC first. <a class="link" href="/docs#pool">Read the pool rules</a>.`;
}

let animatedEpoch = null;
function renderEpochs() {
  const el = $('#epochs');
  const p = pool();
  if (!p) {
    el.innerHTML = '';
    return;
  }
  const list = st.epochs || [];
  if (!list.length) {
    el.innerHTML = `<p class="muted">The first epoch rolls on ${esc(dateET(p.epochEndTs))} after ${esc(timeET(p.epochEndTs))}. Results appear here after each roll.</p>`;
    return;
  }
  const res = list.map((e) => ({ n: e.epoch, r: e.navStart > 0n ? (Number(e.navEnd) / Number(e.navStart) - 1) * 100 : 0, rolled: e.rolledTs }));
  // drawn at the box's own width so labels keep their CSS size on a phone
  const W_ = Math.max(280, Math.round(el.clientWidth || 560)), H = 200, pb = 26, pt = 18;
  const maxAbs = Math.max(0.5, ...res.map((x) => Math.abs(x.r)));
  const zero = pt + (H - pt - pb) / 2;
  const scale = (H - pt - pb) / 2 / maxAbs;
  const bw = Math.min(48, (W_ - 16) / res.length - 10);
  const newest = res[res.length - 1];
  const grow = !reducedMotion() && newest.rolled && now() - newest.rolled < 3 * 86400 && animatedEpoch !== newest.n;
  el.innerHTML = `<svg viewBox="0 0 ${W_} ${H}" role="img" aria-label="Result per epoch: ${res.map((x) => `epoch ${x.n} ${pct(x.r, 2)}`).join(', ')}">
    <line x1="0" x2="${W_}" y1="${zero}" y2="${zero}" stroke="var(--rule)"/>
    ${res
      .map((x, i) => {
        const cx = 8 + i * (bw + 10);
        const h = Math.max(1, Math.abs(x.r) * scale);
        const y = x.r >= 0 ? zero - h : zero;
        const isNew = grow && x === newest;
        return `<rect class="bar ${x.r < 0 ? 'neg-bar' : ''}${isNew ? ' grow' : ''}" x="${cx}" y="${y}" width="${bw}" height="${h}" fill="${x.r >= 0 ? 'var(--pos)' : 'var(--neg)'}"/>
          <text x="${cx + bw / 2}" y="${x.r >= 0 ? y - 6 : y + h + 14}" text-anchor="middle">${pct(x.r, 2)}</text>
          <text x="${cx + bw / 2}" y="${H - 6}" text-anchor="middle">E${x.n}</text>`;
      })
      .join('')}
  </svg>`;
  if (grow) {
    animatedEpoch = newest.n;
    const bar = el.querySelector('.bar.grow');
    bar.style.transform = 'scaleY(0)';
    bar.getBoundingClientRect();
    bar.style.transition = 'transform 600ms cubic-bezier(0.16, 1, 0.3, 1)';
    requestAnimationFrame(() => (bar.style.transform = 'scaleY(1)'));
  }
}

function renderSoFar() {
  const p = pool();
  const el = $('#soFar');
  if (!p) {
    el.innerHTML = '';
    return;
  }
  const inn = u6(p.premiumInEpoch), paid = u6(p.premiumPaidEpoch), fees = u6(p.feesInEpoch);
  // the desk's estimate (GET /api/pool thisEpoch.estimate): everything the pool owns, marked to
  // Jupiter prices and the desk model, minus NAV at the last roll. Only for the epoch it describes.
  const e = st.est && st.est.epoch === p.epoch ? st.est.thisEpoch?.estimate : null;
  const U = ' <span class="meta">USDC</span>';
  const n = (x) => (x == null || !isFinite(Number(x)) ? null : Number(x));
  const rows = [
    ['Premiums received', signedUsdc(inn) + U],
    ['Premiums paid', signedUsdc(-paid) + U],
    ['Vita fees swept in', signedUsdc(fees) + U],
  ];
  if (e) {
    rows.push(
      ['Open options at model value', signedUsdc(n(e.openOptionValueModel) ?? 0) + U],
      ['xStock inventory at market', usdc(n(e.inventoryValue) ?? 0) + U],
      ['Collateral the pool locked', usdc(n(e.collateralInVaults) ?? 0) + U],
      ['Exercised, still to settle', usdc(n(e.exercisedToReceive) ?? 0) + U],
      ['Result so far (estimate)', signedUsdc(n(e.resultSoFar) ?? 0) + U],
    );
  } else {
    rows.push(['Result so far', `${signedUsdc(inn - paid + fees)}${U} <span class="meta">${st.estErr ? 'premiums and fees only: the desk estimate is unavailable' : 'premiums and fees only'}</span>`]);
  }
  el.innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${v}</dd></div>`).join('') +
    (e ? `<p class="meta">Estimate until the roll: NAV now ${esc(usdc(n(e.navNow) ?? 0))} USDC against ${esc(usdc(u6(p.navStart)))} USDC at the last roll. Prices from Jupiter, open options at the desk model mark.${n(e.positionsWithoutPrice) ? ` ${n(e.positionsWithoutPrice)} positions have no price yet and are left out.` : ''}</p>` : '');
}

function meter(label, used, cap, unit, fmt = usdc) {
  const frac = cap > 0 ? Math.min(1, used / cap) : 0;
  return `<div class="risk-row"><div class="top"><span>${label}</span><span class="v num">${fmt(used)} / ${fmt(cap)} ${unit} <span class="meta">${share(frac * 100)}</span></span></div>
    <div class="meter${frac > 0.85 ? ' high' : ''}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(frac * 100)}" aria-label="${label}"><span style="transform:scaleX(${frac})"></span></div></div>`;
}

function renderRisk() {
  const p = pool(), c = cfg();
  const el = $('#risk');
  if (!p || !c) {
    el.innerHTML = '';
    return;
  }
  const nav = u6(p.navStart);
  const rows = [
    meter('Collateral locked', u6(p.lockedUsdc), (nav * c.lockedBps) / 1e4, 'USDC'),
    meter('Premium paid', u6(p.premiumPaidEpoch), (nav * c.premiumBudgetBps) / 1e4, 'USDC'),
  ];
  for (const mk of st.markets || []) {
    if (!mk.enabled) continue;
    const inv = st.inventory.get(mk.poolVault);
    const s = shell.marketByMint(mk.mint)?.symbol || `${mk.mint.slice(0, 4)}…`;
    if (inv == null) continue;
    rows.push(meter(`${s} calls written`, Number(mk.writtenCallsRaw) / 1e8, Number(inv) / 1e8, s, tokens));
  }
  el.innerHTML = rows.join('');
}

function renderTicket() {
  $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === st.mode)));
  const dep = st.mode === 'deposit';
  $('#amtLbl').textContent = dep ? 'Amount' : 'Shares to withdraw';
  $('#amtUnit').textContent = dep ? 'USDC' : 'shares';
  const err = amountError();
  $('#amtErr').textContent = err || '';
  $('#amtErr').hidden = !err;
  $('#amtField').classList.toggle('bad', !!err);
  const p = pool();
  const r = rooms();
  $('#amtNote').textContent = p ? (dep ? `Joins at the next roll: ${dateET(p.epochEndTs)}, ~${timeET(p.epochEndTs + 900)}. Until then it waits outside the pool's risk.` : `Paid at the next roll, ${dateET(p.epochEndTs)}, at that roll's share price. Then claim it here.`) : '';
  const lim = $('#limits');
  if (dep && r) {
    lim.innerHTML = `<div><dt>Your limit</dt><dd class="num">${usdc(u6(r.walletRoom), 'down')} <span class="meta">of ${usdc(u6(r.walletCap))} USDC</span></dd></div>
      <div><dt>Pool room</dt><dd class="num">${usdc(u6(r.poolRoom), 'down')} USDC</dd></div>`;
  } else if (!dep && view()) {
    lim.innerHTML = `<div><dt>Your shares</dt><dd class="num">${tokens(u6(view().shares))}</dd></div>`;
  } else lim.innerHTML = '';
  const b = $('#cta');
  if (st.busy) return;
  const amt = toRaw(st.amtText, 6);
  let text, disabled = false;
  if (!W.address()) text = 'Connect wallet';
  else if (!st.core?.deployed) { text = 'Not live on mainnet yet'; disabled = true; }
  else if (rolling()) { text = 'Rolling, back in a few minutes'; disabled = true; }
  else if (!amt || amt <= 0n) { text = dep ? 'Enter an amount' : 'Enter shares'; disabled = true; }
  else if (err) { text = dep ? 'Check the amount' : 'Check the shares'; disabled = true; }
  else text = dep ? `Deposit ${usdc(u6(amt))} USDC` : `Request withdrawal of ${tokens(u6(amt))} shares`;
  b.textContent = text;
  b.disabled = disabled;
}

function renderYou() {
  const el = $('#you');
  if (!W.address()) {
    el.innerHTML = '<p class="muted">Connect a wallet to see your share of the pool.</p>';
    return;
  }
  if (!st.core) {
    el.innerHTML = '<span class="skel" style="height:80px"></span>';
    return;
  }
  const v = view();
  if (!v) {
    el.innerHTML = '<p class="muted">No deposit yet. Your first deposit joins at the next roll.</p>';
    return;
  }
  el.innerHTML = `<dl class="kv">
      <div><dt>Shares</dt><dd class="num">${tokens(u6(v.shares))}</dd></div>
      <div><dt>Value at last roll</dt><dd class="num">${usdc(u6(v.valueAtLastRoll), 'down')} USDC</dd></div>
      <div><dt>Pending deposit</dt><dd class="num">${usdc(u6(v.pendingDeposit))} USDC</dd></div>
      <div><dt>Pending withdrawal</dt><dd class="num">${tokens(u6(v.pendingWithdrawShares))} shares</dd></div>
      <div><dt>Claimable</dt><dd class="num">${usdc(u6(v.claimable), 'down')} USDC</dd></div>
    </dl>
    ${v.claimable > 0n ? `<button type="button" class="btn btn-secondary btn-block" id="claim" style="margin-top:16px">Claim ${usdc(u6(v.claimable), 'down')} USDC</button>` : ''}`;
  $('#claim')?.addEventListener('click', claim);
}

function render() {
  renderHead();
  renderStats();
  renderEpochs();
  renderSoFar();
  renderRisk();
  renderTicket();
  renderYou();
}

/* ---------------- data ---------------- */

async function loadAll() {
  try {
    st.core = await loadCore({ fresh: true });
    st.rpcErr = false;
  } catch {
    st.rpcErr = true;
  }
  render();
  const p = pool();
  if (!p) return;
  const jobs = [
    loadEpochs(Math.max(0, p.epoch - 52), p.epoch - 1).then((x) => (st.epochs = x)),
    loadAllMarkets().then(async (list) => {
      st.markets = list;
      const accs = await getAccounts(list.map((mk) => mk.poolVault));
      accs.forEach((a, i) => {
        if (a && a.data.length >= 72) st.inventory.set(list[i].poolVault, new DataView(a.data.buffer, a.data.byteOffset).getBigUint64(64, true));
      });
    }),
    api.pool().then((x) => { st.est = x; st.estErr = false; }, () => { st.estErr = true; }),
  ];
  await Promise.allSettled(jobs);
  await loadMine();
}

async function loadMine() {
  const a = W.address(), p = pool();
  st.member = null;
  st.memberEpoch = null;
  st.bal = null;
  if (a && p) {
    try {
      const [mem, bal] = await Promise.all([loadMember(a), loadBalances(a)]);
      st.member = mem;
      st.bal = bal;
      if (mem && mem.pendingEpoch < p.epoch) st.memberEpoch = (await loadEpochs(mem.pendingEpoch, mem.pendingEpoch))[0] || null;
    } catch {}
  }
  render();
}

/* ---------------- transactions ---------------- */

async function run(what, build) {
  const a = W.address();
  if (!a) return shell.connect();
  if (!(await ensureRisk(a))) return;
  st.busy = true;
  const b = $('#cta');
  b.disabled = true;
  const t = txToast(W.walletName(), what);
  try {
    const epochRecord = await epochRecordFor(st.member, pool());
    const instructions = await build(a, epochRecord);
    const vitaIndex = instructions.length - 1;
    await sendInstructions({ payer: a, instructions, sign: W.signTransaction, onStep: (s, x) => { t.step(s, x); if (s === 'wallet') b.textContent = `Waiting for ${W.walletName()}`; if (s === 'sending') b.textContent = 'Sending'; }, layout: { vitaIndex } });
    st.amtText = '';
    $('#amt').value = '';
  } catch (e) {
    t.fail(e);
  }
  st.busy = false;
  await loadAll();
}

$('#cta').addEventListener('click', () => {
  if (!W.address()) return shell.connect();
  const amt = toRaw(st.amtText, 6);
  if (!amt || amountError()) return;
  if (st.mode === 'deposit') {
    run(`Deposit ${usdc(u6(amt))} USDC`, async (a, epochRecord) => [await poolDepositIx({ owner: a, amount: amt, epochRecord })]);
  } else {
    run(`Request withdrawal of ${tokens(u6(amt))} shares`, async (a, epochRecord) => [await poolRequestWithdrawIx({ owner: a, shares: amt, epochRecord })]);
  }
});

function claim() {
  const v = view();
  run(`Claim ${usdc(u6(v?.claimable ?? 0n), 'down')} USDC`, async (a, epochRecord) => [
    await createAtaIdempotentIx({ payer: a, owner: a, mint: USDC_MINT, tokenProgram: PROGRAMS.token }),
    await poolClaimIx({ owner: a, epochRecord }),
  ]);
}

$$('[data-mode]').forEach((b) =>
  b.addEventListener('click', () => {
    st.mode = b.dataset.mode;
    st.amtText = '';
    $('#amt').value = '';
    render();
  }),
);
$('#amt').addEventListener('input', (e) => {
  st.amtText = e.target.value.trim();
  renderTicket();
});
$('#max').addEventListener('click', () => {
  let raw = 0n;
  if (st.mode === 'deposit') {
    const r = rooms();
    raw = st.bal ? st.bal.usdc : 0n;
    if (r) raw = [raw, r.walletRoom, r.poolRoom].reduce((x, y) => (y < x ? y : x));
    st.amtText = (Number(raw / 10000n) / 100).toFixed(2);
  } else {
    raw = view()?.shares ?? 0n;
    st.amtText = `${raw / 1000000n}.${(raw % 1000000n).toString().padStart(6, '0')}`;
  }
  $('#amt').value = st.amtText;
  renderTicket();
});

W.onWallet(loadMine);
loadAll();
setInterval(() => document.visibilityState === 'visible' && loadAll(), 60000);
