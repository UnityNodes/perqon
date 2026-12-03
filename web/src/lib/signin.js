// Quote sign-in (server/README.md "Quote sign-in", server/src/session.ts). The wallet signs this
// text once, with no transaction and no fee; the desk then signs quotes for that wallet for 7
// days. The text must match the server's byte for byte. When the server runs with
// QUOTE_AUTH=off (/api/config.quoteAuth === 'off') it ignores `auth`, so nothing is signed.
import { api, sessionMessage } from './api.js';
import * as W from './wallet.js';
import { modal } from './ui.js';
import { esc } from './format.js';
import { bytesToB64 } from './rpc.js';
import { PROGRAM_ID } from './env.js';

export const SESSION_S = 7 * 86400;

export { sessionMessage };

let cfgP = null;
/** /api/config once per page: { quoteAuth: 'required'|'off', programId, ... }. */
export function deskConfig() {
  if (!cfgP) cfgP = api.config().catch((e) => { cfgP = null; throw e; });
  return cfgP;
}

const key = (w) => `vita.quoteAuth.v1.${w}`;
const nowS = () => Math.floor(Date.now() / 1000);

function stored(wallet) {
  try {
    const a = JSON.parse(localStorage.getItem(key(wallet)) || 'null');
    // keep a minute of margin so a request never carries a session that ends in flight
    if (a && Number.isInteger(a.expires) && a.expires > nowS() + 60 && typeof a.signature === 'string') return a;
  } catch {}
  return null;
}
export function forgetAuth(wallet) {
  try { localStorage.removeItem(key(wallet)); } catch {}
}

/** Shows the exact text first, then asks the wallet to sign it. Resolves { expires, signature } or null. */
async function signIn(wallet, programId) {
  const expires = nowS() + SESSION_S - 60;
  const text = sessionMessage(wallet, programId, expires);
  const go = await new Promise((resolve) => {
    let ok = false;
    modal({
      label: 'Sign in to get prices',
      onClose: () => resolve(ok),
      render(box, close) {
        box.innerHTML = `<h2>Sign in to get prices</h2>
          <p class="muted">The desk signs prices only for wallets that signed this text. It is not a transaction and costs nothing. It lasts 7 days on this browser.</p>
          <pre class="sign-text">${esc(text)}</pre>
          <div class="actions">
            <button type="button" class="btn btn-quiet" data-x>Not now</button>
            <button type="button" class="btn btn-primary" data-ok autofocus>Sign in ${esc(W.walletName())}</button>
          </div>`;
        box.querySelector('[data-x]').onclick = () => close();
        box.querySelector('[data-ok]').onclick = () => { ok = true; close(); };
      },
    });
  });
  if (!go) return null;
  const msg = new TextEncoder().encode(text);
  const out = await W.signMessage(msg);
  const signed = out?.signedMessage ? new Uint8Array(out.signedMessage) : msg;
  if (signed.length !== msg.length || signed.some((b, i) => b !== msg[i])) {
    throw new Error(`${W.walletName()} changed the text before signing, so the desk can't check it. Try another wallet.`);
  }
  const auth = { expires, signature: bytesToB64(new Uint8Array(out.signature)) };
  try { localStorage.setItem(key(wallet), JSON.stringify(auth)); } catch {}
  return auth;
}

/**
 * `auth` for POST /api/quote: undefined when the desk does not check it, the stored session
 * when it is still valid, otherwise a fresh signature. Throws Error('...') when the person
 * declines, so the caller can stop without a toast storm.
 */
export async function quoteAuth(wallet, { fresh = false } = {}) {
  const cfg = await deskConfig();
  if (cfg.quoteAuth === 'off') return undefined;
  if (fresh) forgetAuth(wallet);
  const have = stored(wallet);
  if (have) return have;
  const a = await signIn(wallet, cfg.programId || PROGRAM_ID);
  if (!a) {
    const e = new Error('Sign in with your wallet to get a price.');
    e.declined = true;
    throw e;
  }
  return a;
}
