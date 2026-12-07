// Invite (docs/01_ВКЛАДКИ.md §9): GET /api/referral/:wallet, GET /api/referral-terms and POST /api/referral/bind
// (server/src/indexer.ts referralView, referralTerms, bindReferral). The wallet signs the exact text of
// referralMessage(code, wallet, nonce); the desk checks it against the wallet's key.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import '../invite.css';
import { mountShell, shell } from '../lib/shell.js';
import { api, referralMessage } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { bytesToB64 } from '../lib/rpc.js';
import { $, copy, toast } from '../lib/ui.js';
import { usdc, dateET, timeET, short, esc, now } from '../lib/format.js';
import { txUrl, accountUrl } from '../lib/env.js';

mountShell();

const REF_KEY = 'vita.ref.v1';
const CODE_RE = /^[1-9A-HJ-NP-Za-km-z]{4,12}$/;

// a code from ?r= is kept until this wallet binds or the person dismisses it
const fromUrl = new URLSearchParams(location.search).get('r');
if (fromUrl && CODE_RE.test(fromUrl)) {
  try { localStorage.setItem(REF_KEY, fromUrl); } catch {}
}
const pendingCode = () => {
  try {
    const c = localStorage.getItem(REF_KEY);
    return c && CODE_RE.test(c) ? c : null;
  } catch {
    return null;
  }
};

const st = { ref: null, err: null, builderOn: null, nonce: null, busy: false, terms: null };
const hs = { q: '', range: 'all', key: 'joinedAt', dir: -1 };

function newNonce() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(r, (x) => abc[x % abc.length]).join('');
}

const sharePct = (t) => `${Math.round(Number(t.share) * 100)}%`;

/* ---------- hero and terms ---------- */

function renderHero() {
  const t = st.terms;
  $('#invTitle').innerHTML = t ? `Earn <span class="acc">${esc(sharePct(t))}</span> of the fee when friends trade perps` : 'Earn when friends trade perps';
  const el = $('#invActions');
  const w = W.address();
  if (!w) {
    el.innerHTML = '<button type="button" class="btn btn-primary" id="conn">Connect wallet</button>';
    $('#conn').onclick = () => shell.connect();
    return;
  }
  if (st.err) {
    el.innerHTML = `<span class="meta">Invite data unavailable: ${esc(st.err)}</span>`;
    return;
  }
  const r = st.ref;
  if (!r) {
    el.innerHTML = '<span class="skel" style="width:360px;max-width:100%;height:44px"></span>';
    return;
  }
  const link = location.origin + r.link;
  el.innerHTML = `<div class="inv-link"><span class="url">${esc(link)}</span><button type="button" class="btn btn-primary btn-sm" id="copyLink">Copy</button></div><span class="inv-code">Code ${esc(r.code)}</span>`;
  $('#copyLink').onclick = async () => {
    await copy(link);
    toast({ title: 'Link copied', timeout: 2500 });
  };
}

function renderTerms() {
  const t = st.terms;
  if (!t) {
    $('#terms').innerHTML = '';
    return;
  }
  const pay = String(t.payout || '');
  const tiles = [
    [sharePct(t), 'of the fee on their perps fills'],
    [`${Number(t.days)} days`, 'from the day a friend joins'],
    [pay.charAt(0).toUpperCase() + pay.slice(1), 'Payouts in USDC'],
    [`${Number(t.unlockVolume)} USDC`, 'of your own perps volume to start'],
  ];
  $('#terms').innerHTML = tiles.map(([v, l]) => `<li><b class="num">${esc(v)}</b><span>${esc(l)}</span></li>`).join('');
}

/* ---------- your numbers ---------- */

function renderMine() {
  const el = $('#mine');
  const r = st.ref;
  if (!W.address() || st.err || !r) {
    el.innerHTML = '';
    return;
  }
  const own = Number(r.ownVolume) || 0;
  const need = Number(r.unlockVolume) || 0;
  const fill = need > 0 ? Math.min(1, own / need) : 0;
  const builderNote = st.builderOn === false ? '<p class="meta">Earnings start once the Perqon builder code is registered.</p>' : '';
  el.innerHTML = `
    <div class="summary">
      <div class="stat"><div class="k">Invitees</div><div class="v num">${Number(r.invitees) || 0}</div></div>
      <div class="stat"><div class="k">Their volume</div><div class="v num">${esc(usdc(Number(r.inviteeVolume) || 0))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Earned</div><div class="v num">${esc(usdc(Number(r.earned) || 0, 'down'))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Paid</div><div class="v num">${esc(usdc(Number(r.paid) || 0, 'down'))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Next payout</div><div class="v">${r.nextPayout ? esc(dateET(r.nextPayout)) : 'not scheduled'}</div>${r.nextPayout ? `<div class="s">${esc(timeET(r.nextPayout))}</div>` : ''}</div>
    </div>
    ${
      r.unlocked
        ? ''
        : `<div class="inv-prog">
      <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${own}" aria-label="Your perps volume toward the threshold"><span style="transform:scaleX(${fill})"></span></div>
      <p class="meta num">${esc(usdc(own))} of ${esc(usdc(need))} USDC to start earning</p>
    </div>`
    }
    ${builderNote}
    ${
      r.invitedBy
        ? `<p class="meta">You joined with code ${esc(r.invitedBy.code)} from <a class="link addr" href="${esc(accountUrl(r.invitedBy.referrer))}" target="_blank" rel="noopener">${esc(short(r.invitedBy.referrer))}</a> on ${esc(dateET(Number(r.invitedBy.bound_at)))}.</p>`
        : ''
    }`;
}

/* ---------- rewards history ---------- */

const COLS = [
  { key: 'joinedAt', label: 'Date joined', sort: true },
  { key: 'volume', label: 'Total volume, USDC', sort: true, r: true },
  { key: 'fees', label: 'Fee paid, USDC', sort: true, r: true },
  { key: 'reward', label: 'Your reward, USDC', sort: true, r: true },
];

function visibleFriends() {
  const all = Array.isArray(st.ref?.friends) ? st.ref.friends : [];
  const q = hs.q.trim().toLowerCase();
  const since = hs.range === 'all' ? 0 : now() - Number(hs.range) * 86400;
  return all
    .filter((f) => Number(f.joinedAt) >= since && (!q || String(f.wallet).toLowerCase().includes(q)))
    .sort((a, b) => (Number(a[hs.key]) - Number(b[hs.key])) * hs.dir);
}

function emptyBox(text) {
  return `<div class="inv-empty"><p>${esc(text)}</p></div>`;
}

function renderHistory() {
  const el = $('#hist');
  const csv = $('#histCsv');
  csv.disabled = true;
  if (!W.address()) {
    el.innerHTML = emptyBox('Connect your wallet first.');
    return;
  }
  if (st.err) {
    el.innerHTML = emptyBox("Can't load your invites right now.");
    return;
  }
  if (!st.ref) {
    el.innerHTML = '<div class="inv-empty"><span class="skel" style="width:100%;height:18px"></span><span class="skel" style="width:100%;height:18px"></span></div>';
    return;
  }
  const all = Array.isArray(st.ref.friends) ? st.ref.friends : [];
  if (!all.length) {
    el.innerHTML = emptyBox('No friends yet. Share your link.');
    return;
  }
  const rows = visibleFriends();
  if (!rows.length) {
    el.innerHTML = emptyBox('No matches.');
    return;
  }
  csv.disabled = false;
  const head = COLS.map((c) => `<th scope="col"${c.r ? ' class="r"' : ''}${hs.key === c.key ? ` aria-sort="${hs.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="th-sort" data-sort="${c.key}">${esc(c.label)}</button></th>`).join('');
  const body = rows
    .map(
      (f) =>
        `<tr><td class="id"><a class="link addr" href="${esc(accountUrl(f.wallet))}" target="_blank" rel="noopener">${esc(short(f.wallet))}</a></td><td>${esc(dateET(Number(f.joinedAt)))}</td><td class="num r">${esc(usdc(Number(f.volume) || 0))}</td><td class="num r">${esc(usdc(Number(f.fees) || 0, 'down'))}</td><td class="num r">${esc(usdc(Number(f.reward) || 0, 'down'))}</td></tr>`,
    )
    .join('');
  el.innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th scope="col">Friend's address</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function downloadCsv() {
  const rows = visibleFriends();
  if (!rows.length) return;
  const lines = [
    ["Friend's address", 'Date joined (UTC)', 'Total volume (USDC)', 'Fee paid (USDC)', 'Your reward (USDC)'],
    ...rows.map((f) => [f.wallet, new Date(Number(f.joinedAt) * 1000).toISOString(), Number(f.volume).toFixed(2), Number(f.fees).toFixed(4), Number(f.reward).toFixed(4)]),
  ];
  const text = lines.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = `data:text/csv;charset=utf-8,${encodeURIComponent(text)}`;
  a.download = 'perqon-invite-rewards.csv';
  document.body.append(a);
  a.click();
  a.remove();
}

$('#hist').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  if (hs.key === b.dataset.sort) hs.dir = -hs.dir;
  else {
    hs.key = b.dataset.sort;
    hs.dir = -1;
  }
  renderHistory();
});
$('#histQ').addEventListener('input', (e) => {
  hs.q = e.target.value;
  renderHistory();
});
$('#histRange').addEventListener('change', (e) => {
  hs.range = e.target.value;
  renderHistory();
});
$('#histCsv').addEventListener('click', downloadCsv);

/* ---------- payouts ---------- */

function renderPays() {
  const el = $('#pays');
  const r = st.ref;
  if (!W.address()) {
    el.innerHTML = emptyBox('Connect your wallet first.');
    return;
  }
  if (st.err || !r) {
    el.innerHTML = st.err ? emptyBox("Can't load your payouts right now.") : '<div class="inv-empty"><span class="skel" style="width:100%;height:18px"></span></div>';
    return;
  }
  const payouts = Array.isArray(r.payouts) ? r.payouts : [];
  el.innerHTML = payouts.length
    ? `<div class="table-wrap"><table class="t"><thead><tr><th scope="col">Date</th><th scope="col" class="r">Amount, USDC</th><th scope="col">Transaction</th></tr></thead><tbody>${payouts
        .map(
          (p) => `<tr><td>${esc(dateET(Number(p.ts)))}</td><td class="num r">${esc(usdc(Number(p.amount), 'down'))}</td><td>${p.signature ? `<a class="link" href="${esc(txUrl(p.signature))}" target="_blank" rel="noopener">${esc(short(p.signature))}</a>` : 'no transaction recorded'}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : emptyBox('No payouts yet.');
}

/* ---------- accepting an invite ---------- */

function renderBind() {
  const el = $('#bind');
  const code = pendingCode();
  const w = W.address();
  const r = st.ref;
  if (!code || (w && r && r.invitedBy)) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  if (!w) {
    el.innerHTML = `<div class="panel p1-reg"><h2 id="bindTitle" class="panel-title">Invite from ${esc(code)}</h2><p>Connect a wallet to accept it.</p></div>`;
    return;
  }
  if (!r) {
    el.innerHTML = `<div class="panel p1-reg"><h2 id="bindTitle" class="panel-title">Invite from ${esc(code)}</h2><p class="meta">Checking your wallet</p></div>`;
    return;
  }
  if (r.code === code) {
    el.innerHTML = `<div class="panel p1-reg"><h2 id="bindTitle" class="panel-title">This is your own code</h2><p>You can't invite yourself.</p><button type="button" class="btn btn-quiet" id="dropRef">Dismiss</button></div>`;
    $('#dropRef').onclick = dismiss;
    return;
  }
  if (!st.nonce) st.nonce = newNonce();
  const msg = referralMessage(code, w, st.nonce);
  el.innerHTML = `<div class="panel p1-reg">
      <h2 id="bindTitle" class="panel-title">Accept the invite from ${esc(code)}</h2>
      <p>A wallet can be bound once, and it can't be changed.</p>
      <p class="p1-msg">${esc(msg)}</p>
      <div class="row-links">
        <button type="button" class="btn btn-primary" id="acceptRef"${st.busy ? ' disabled' : ''}>Sign and accept</button>
        <button type="button" class="btn btn-quiet" id="dropRef">Not now</button>
      </div>
      <p class="field-error" id="bindErr" hidden></p>
    </div>`;
  $('#acceptRef').onclick = () => accept(code, w, msg);
  $('#dropRef').onclick = dismiss;
}

function dismiss() {
  try { localStorage.removeItem(REF_KEY); } catch {}
  renderBind();
}

async function accept(code, wallet, msg) {
  const err = $('#bindErr');
  st.busy = true;
  $('#acceptRef').disabled = true;
  err.hidden = true;
  try {
    const bytes = new TextEncoder().encode(msg);
    const out = await W.signMessage(bytes);
    const signed = out?.signedMessage;
    if (signed && (signed.length !== bytes.length || signed.some((b, i) => b !== bytes[i]))) {
      throw new Error('The wallet changed the text before signing.');
    }
    await api.bindReferral({ wallet, code, nonce: st.nonce, signature: bytesToB64(out.signature) });
    try { localStorage.removeItem(REF_KEY); } catch {}
    toast({ title: `Invite from ${code} accepted`, kind: 'ok', timeout: 5000 });
    st.nonce = null;
    await load();
  } catch (e) {
    st.busy = false;
    if (e?.cancelled) {
      renderBind();
      return;
    }
    renderBind();
    const el = $('#bindErr');
    if (el) {
      el.textContent = e.message || 'The invite could not be accepted.';
      el.hidden = false;
    }
    return;
  }
  st.busy = false;
  renderBind();
}

/* ---------- data ---------- */

function renderAll() {
  renderHero();
  renderMine();
  renderBind();
  renderHistory();
  renderPays();
}

async function load() {
  const w = W.address();
  st.ref = null;
  st.err = null;
  st.nonce = null;
  renderAll();
  if (!w) return;
  try {
    const r = await api.referral(w);
    if (W.address() !== w) return;
    st.ref = r;
  } catch (e) {
    st.err = e.message || "can't reach the desk right now.";
  }
  renderAll();
}

async function loadTerms() {
  try {
    st.terms = await api.referralTerms();
  } catch {
    st.terms = null;
  }
  renderHero();
  renderTerms();
}

async function loadBuilder() {
  try {
    st.builderOn = (await api.health())?.phoenix?.builderConfigured === true;
  } catch {
    st.builderOn = null;
  }
  renderMine();
}

W.onWallet(() => load());
load();
loadTerms();
loadBuilder();
