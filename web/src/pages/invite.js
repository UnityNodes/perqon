// Invite (docs/01_ВКЛАДКИ.md §9): GET /api/referral/:wallet and POST /api/referral/bind
// (server/src/indexer.ts referralView, bindReferral). The wallet signs the exact text of
// referralMessage(code, wallet, nonce); the desk checks it against the wallet's key.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import { mountShell, shell } from '../lib/shell.js';
import { api, referralMessage } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { bytesToB64 } from '../lib/rpc.js';
import { $, copy, toast } from '../lib/ui.js';
import { usdc, dateET, timeET, short, esc } from '../lib/format.js';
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

const st = { ref: null, err: null, builderOn: null, nonce: null, busy: false };

function newNonce() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(r, (x) => abc[x % abc.length]).join('');
}

/* ---------- your link and earnings ---------- */

function renderMine() {
  const el = $('#mine');
  const w = W.address();
  if (!w) {
    el.innerHTML = `<div class="panel p1-reg"><h2 class="panel-title">Your link</h2><div class="empty"><p>Connect a wallet to get your invite link.</p><button type="button" class="btn btn-secondary" id="conn">Connect a wallet</button></div></div>`;
    $('#conn').onclick = () => shell.connect();
    return;
  }
  if (st.err) {
    el.innerHTML = `<div class="panel p1-reg"><p class="empty">Invite data unavailable: ${esc(st.err)}</p></div>`;
    return;
  }
  const r = st.ref;
  if (!r) {
    el.innerHTML = `<div class="panel p1-reg"><p class="meta">Loading</p></div>`;
    return;
  }
  const link = location.origin + r.link;
  const own = Number(r.ownVolume) || 0;
  const need = Number(r.unlockVolume) || 0;
  const fill = need > 0 ? Math.min(1, own / need) : 0;
  const payouts = Array.isArray(r.payouts) ? r.payouts : [];
  const share = Math.round((Number(r.share) || 0) * 100);
  const builderNote =
    st.builderOn === false ? '<p class="meta">Perps fills through Vita start once the Vita builder code is registered with Phoenix. Until then there is nothing to share.</p>' : '';
  el.innerHTML = `
    <div class="panel p1-reg">
      <h2 class="panel-title">Your link</h2>
      <div class="p1-link">
        <span class="big num">${esc(link)}</span>
        <button type="button" class="btn btn-secondary btn-sm" id="copyLink">Copy</button>
      </div>
      <p class="meta">Code ${esc(r.code)}. It is made from your wallet address and never changes.</p>
    </div>

    <div class="p1-progress">
      <p>${r.unlocked ? 'Active: your share is counted.' : `Your share starts counting after ${esc(usdc(need))} USDC of your own perps volume through Vita.`}</p>
      <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${own}" aria-label="Your perps volume toward the threshold"><span style="transform:scaleX(${fill})"></span></div>
      <p class="meta num">${esc(usdc(own))} of ${esc(usdc(need))} USDC</p>
    </div>

    <p>You get ${share}% of the Vita builder fee on your invitees' perps fills for ${Number(r.days) || 0} days after each one joins. Paid weekly in USDC.</p>
    ${builderNote}

    <div class="summary">
      <div class="stat"><div class="k">Invitees</div><div class="v num">${Number(r.invitees) || 0}</div></div>
      <div class="stat"><div class="k">Their volume</div><div class="v num">${esc(usdc(Number(r.inviteeVolume) || 0))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Earned</div><div class="v num">${esc(usdc(Number(r.earned) || 0, 'down'))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Paid</div><div class="v num">${esc(usdc(Number(r.paid) || 0, 'down'))} <span class="unit">USDC</span></div></div>
      <div class="stat"><div class="k">Next payout</div><div class="v">${r.nextPayout ? esc(dateET(r.nextPayout)) : 'not scheduled'}</div>${r.nextPayout ? `<div class="s">${esc(timeET(r.nextPayout))}</div>` : ''}</div>
    </div>

    <section aria-labelledby="payTitle">
      <h2 id="payTitle" class="section-title">Payouts</h2>
      ${
        payouts.length
          ? `<div class="table-wrap"><table class="t"><thead><tr><th scope="col">Date</th><th scope="col">Amount, USDC</th><th scope="col">Transaction</th></tr></thead><tbody>${payouts
              .map(
                (p) => `<tr><td>${esc(dateET(Number(p.ts)))}</td><td class="num">${esc(usdc(Number(p.amount), 'down'))}</td><td>${p.signature ? `<a class="link" href="${esc(txUrl(p.signature))}" target="_blank" rel="noopener">${esc(short(p.signature))}</a>` : 'no transaction recorded'}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : '<p class="empty">No payouts yet.</p>'
      }
      <p class="field-note">${esc(r.note || '')}</p>
    </section>

    ${
      r.invitedBy
        ? `<p class="meta">You joined with code ${esc(r.invitedBy.code)} from <a class="link addr" href="${esc(accountUrl(r.invitedBy.referrer))}" target="_blank" rel="noopener">${esc(short(r.invitedBy.referrer))}</a> on ${esc(dateET(Number(r.invitedBy.bound_at)))}.</p>`
        : ''
    }`;
  $('#copyLink').onclick = async () => {
    await copy(link);
    toast({ title: 'Link copied', timeout: 2500 });
  };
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
    el.innerHTML = `<div class="panel p1-reg"><h2 id="bindTitle" class="panel-title">Invite from ${esc(code)}</h2><p>Connect a wallet to accept it. Your wallet signs a short message; no transaction, no fee.</p></div>`;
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
      <p>Your wallet signs this text. No transaction, no fee. A wallet can be bound once, before its first perps trade through Vita, and the binding can't be changed.</p>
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
      throw new Error("The wallet changed the text before signing, so the desk can't check it.");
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

async function load() {
  const w = W.address();
  st.ref = null;
  st.err = null;
  st.nonce = null;
  renderMine();
  renderBind();
  if (!w) return;
  try {
    const r = await api.referral(w);
    if (W.address() !== w) return;
    st.ref = r;
  } catch (e) {
    st.err = e.message || "can't reach the desk right now.";
  }
  renderMine();
  renderBind();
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
loadBuilder();
