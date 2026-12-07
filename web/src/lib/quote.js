// Firm quote lifecycle shared by Earn, Options and Portfolio (ported from Vita's trade.js
// and earn.js): Review asks the desk for a signed 45 s quote, the button counts down
// ("Sell for 0.1354 USDC" + "45s"), a quote that runs out is fetched again once
// automatically, then "Quote expired" + "Get new price". The quote bytes are decoded and
// checked against what the screen shows before the wallet is asked to sign.
import { api } from './api.js';
import * as W from './wallet.js';
import { decodeQuote, checkQuote, bytesFrom, quoteTradeInstructions, sendInstructions, ed25519Data, pdas, QUOTE_SIZE } from './tx.js';
import { getAddressEncoder, address } from '@solana/kit';
import { quoteAuth } from './signin.js';
import { loadCore } from './chain.js';
import { ensureRisk } from './risk.js';
import { txToast } from './ui.js';
import { now, esc } from './format.js';
import { setFaviconRing } from './favicon.js';
import { shell } from './shell.js';

const LOCK_S = 4; // the last seconds are not enough to sign and land

/** POST /api/quote takes the action as a string (server/src/quotes.ts actionOf). */
export const ACTION_NAME = ['sell_call', 'sell_put', 'buy_call', 'buy_put', 'close'];
const actionName = (a) => (typeof a === 'number' ? ACTION_NAME[a] : a);
const addrBytes = (a) => Uint8Array.from(getAddressEncoder().encode(address(a)));
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * button: the primary button element
 * request(): body for POST /api/quote ({ market, action, strike, expiry, size in token units, position? }),
 *   or throws Error(text) when the form is not valid. `action` may be the number or the server's string.
 * expect(): { action, mint, sizeRaw, position? } that the returned quote must match
 * label(decoded, resp): text of the live button, e.g. "Sell for 0.1354 USDC"
 * idle(): { text, disabled } for the idle button (Review, a blocking reason, ...)
 * onQuote(decoded, resp) / onClear(): let the page show quote details
 * onDone(signature, decoded, resp): after confirmation
 * kind: 'fill' | 'close'
 */
export function quoteFlow(o) {
  const st = { q: null, resp: null, phase: 'idle', retried: false, timer: 0 };
  const b = o.button;

  const set = (html, disabled = false) => {
    b.innerHTML = html;
    b.disabled = disabled;
  };

  function idle() {
    st.phase = 'idle';
    if (!W.address()) return set('Connect wallet');
    const s = o.idle ? o.idle() : { text: 'Review' };
    set(esc(s.text), !!s.disabled);
  }

  function clear() {
    clearInterval(st.timer);
    st.q = null;
    st.resp = null;
    st.retried = false;
    setFaviconRing(null);
    o.onClear?.();
    if (st.phase !== 'sending') idle();
  }

  function tick() {
    if (!st.q || st.phase === 'sending') return;
    const left = st.q.validUntil - now();
    setFaviconRing(left > 0 ? Math.min(1, left / 45) : null);
    if (left > LOCK_S) {
      st.phase = 'live';
      set(`<span>${esc(o.label(st.q, st.resp))}</span><span class="count">${left}s</span>`);
      return;
    }
    if (left > 0) {
      st.phase = 'locking';
      set(`<span>Quote ends</span><span class="count">${left}s</span>`, true);
      return;
    }
    clearInterval(st.timer);
    setFaviconRing(null);
    if (!st.retried && document.visibilityState === 'visible') {
      st.retried = true;
      fetchQuote().catch(expired);
      return;
    }
    expired();
  }

  function expired() {
    clearInterval(st.timer);
    st.phase = 'expired';
    set('<span>Quote expired</span><span class="count">Get new price</span>');
    st.q = null;
    o.onClear?.();
  }

  async function fetchQuote() {
    st.phase = 'fetching';
    set('Getting a firm price', true);
    const body = o.request();
    const wallet = W.address();
    const ask = async (fresh) => api.quote({ ...body, action: actionName(body.action), wallet, auth: await quoteAuth(wallet, { fresh }) });
    let resp;
    try {
      resp = await ask(false);
    } catch (e) {
      // 401: the stored sign-in was refused (expired or another program id); sign once more
      if (e.status !== 401) throw e;
      resp = await ask(true);
    }
    const bytes = bytesFrom(resp.quote, QUOTE_SIZE);
    const q = checkQuote(decodeQuote(bytes), { wallet, ...o.expect() });
    if (q.validUntil <= now() + LOCK_S) throw new Error('The desk sent a price that already expired. Try again.');
    const sig = bytesFrom(resp.signature, 64);
    // the quoter key must be the one in the on-chain Config, or the program rejects the fill
    const core = shell.core || (await loadCore());
    const quoter = core?.config?.quoter;
    if (!quoter) throw new Error("Can't read the desk key from the program. Try again.");
    if (resp.quoterPubkey && resp.quoterPubkey !== quoter) throw new Error("The desk signed with a key that isn't the program's quoter. Not sending.");
    // the server also sends the Ed25519 instruction data; it must equal what this page builds
    if (resp.ed25519IxData && !sameBytes(bytesFrom(resp.ed25519IxData), ed25519Data(addrBytes(quoter), sig, bytes))) {
      throw new Error("The desk's signature data doesn't match the quote. Not sending.");
    }
    if (o.kind !== 'close' && resp.position && resp.position !== (await pdas.position(q.quoteId)).address) {
      throw new Error("The desk named a different position account. Not sending.");
    }
    st.q = q;
    st.resp = { ...resp, bytes, sig, quoter };
    o.onQuote?.(q, st.resp);
    clearInterval(st.timer);
    tick();
    st.timer = setInterval(tick, 500);
  }

  async function send() {
    const q = st.q, resp = st.resp;
    if (!q || q.validUntil - now() <= LOCK_S) return;
    clearInterval(st.timer);
    setFaviconRing(null);
    st.phase = 'sending';
    set(`Waiting for ${esc(W.walletName())}`, true);
    const t = txToast(W.walletName(), o.what ? o.what(q, resp) : '');
    try {
      const quoter = resp.quoter;
      const user = W.address();
      const { instructions, vitaIndex } = await quoteTradeInstructions({ user, quoteBytes: resp.bytes, signature: resp.sig, quoter, kind: o.kind || 'fill' });
      const sig = await sendInstructions({
        payer: user,
        instructions,
        sign: W.signTransaction,
        ticker: o.ticker?.(),
        layout: { vitaIndex, edIndex: vitaIndex - 1 },
        onStep: (s, x) => {
          t.step(s, x);
          if (s === 'sending') set('Sending', true);
        },
      });
      st.phase = 'idle';
      st.q = null;
      await o.onDone?.(sig, q, resp);
      clear();
    } catch (e) {
      t.fail(e);
      st.phase = 'idle';
      clear();
    }
  }

  b.addEventListener('click', async () => {
    if (st.phase === 'fetching' || st.phase === 'sending' || st.phase === 'locking') return;
    if (!W.address()) {
      await shell.connect();
      idle();
      return;
    }
    if (st.phase === 'live') return send();
    if (!(await ensureRisk(W.address()))) return;
    try {
      st.retried = false;
      await fetchQuote();
    } catch (e) {
      clear();
      if (e.declined || e.cancelled) return;
      const t = txToast(W.walletName(), '');
      t.fail({ message: e.message || "Can't reach the desk right now." });
    }
  });

  W.onWallet(() => clear());
  idle();
  return {
    reset: clear,
    refresh: () => (st.phase === 'idle' ? idle() : null),
    get live() { return !!st.q; },
    get phase() { return st.phase; },
    start: () => b.click(),
  };
}
