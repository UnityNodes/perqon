// Devnet test tokens. A desk on devnet can mint test USDC and test xStocks to any wallet
// (POST /api/faucet, no signature) and says so with `faucet: true` in /api/config. Nothing here
// shows up unless the desk says that.
import { api, deskConfig } from './api.js';

/** True when this desk runs a faucet. False on any error, so nothing is offered that cannot work. */
export async function faucetOn() {
  try {
    return (await deskConfig()).faucet === true;
  } catch {
    return false;
  }
}

const fmt = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(n);
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

/** "Added 5,000 USDC and 2 each of NVDAx, AAPLx." from the faucet's `minted` map. */
export function mintedText(minted) {
  const m = minted || {};
  const parts = [];
  if (m.USDC > 0) parts.push(`${fmt(m.USDC)} USDC`);
  const byAmount = new Map();
  for (const [name, n] of Object.entries(m)) {
    if (name === 'USDC' || !(n > 0)) continue;
    byAmount.set(n, [...(byAmount.get(n) || []), name]);
  }
  for (const [n, names] of byAmount) parts.push(names.length === 1 ? `${fmt(n)} ${names[0]}` : `${fmt(n)} each of ${list(names)}`);
  return parts.length ? `Added ${list(parts)}.` : 'Test tokens added.';
}

const subs = new Set();
/** cb() after test tokens landed, so a page can read the balances again. Returns an unsubscribe. */
export function onBalances(cb) {
  subs.add(cb);
  return () => subs.delete(cb);
}
const announce = () => subs.forEach((cb) => { try { cb(); } catch (e) { console.error(e); } });

let inFlight = false;
/**
 * Asks the desk for test tokens for `wallet`. `say(text, isError)` shows the outcome: the desk's own
 * sentence when it refuses (rate limit, faucet off), otherwise what was added. `busy(true|false)`
 * brackets the request. Pages listening through onBalances() read their balances again, once now and
 * once a few seconds later because a second RPC node can lag behind the one that confirmed.
 * Resolves true when tokens were added.
 */
export async function claimTestTokens(wallet, { say, busy = () => {} }) {
  if (inFlight) return false;
  inFlight = true;
  busy(true);
  try {
    const r = await api.faucet(wallet);
    say(mintedText(r.minted), false);
    announce();
    setTimeout(announce, 4000).unref?.();
    return true;
  } catch (e) {
    say(e?.message || "Can't get test tokens right now.", true);
    return false;
  } finally {
    inFlight = false;
    busy(false);
  }
}
