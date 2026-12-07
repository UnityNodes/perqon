// Wallet Standard: find Solana wallets, connect, sign transactions and messages.
// Order in the picker: Solflare, Phantom, Backpack, then the rest.
import { getWallets } from '@wallet-standard/app';
import { CHAIN } from './env.js';

const ORDER = ['Solflare', 'Phantom', 'Backpack'];
const KEY = 'vita.wallet';
const CONNECT = 'standard:connect';
const DISCONNECT = 'standard:disconnect';
const EVENTS = 'standard:events';
const SIGN_TX = 'solana:signTransaction';
const SIGN_MSG = 'solana:signMessage';

export const GET_WALLETS = [
  { name: 'Solflare', url: 'https://solflare.com/download' },
  { name: 'Phantom', url: 'https://phantom.com/download' },
];

export class WalletError extends Error {
  constructor(message, { cancelled } = {}) {
    super(message);
    this.name = 'WalletError';
    this.cancelled = !!cancelled;
  }
}

const state = { wallet: null, account: null };
const subs = new Set();
const { get, on } = getWallets();

const usable = (w) =>
  w.features?.[CONNECT] && w.features?.[SIGN_TX] && (w.chains || []).some((c) => String(c).startsWith('solana:'));

/** Detected Solana wallets in picker order. */
export function wallets() {
  return get()
    .filter(usable)
    .sort((a, b) => {
      const ia = ORDER.indexOf(a.name), ib = ORDER.indexOf(b.name);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
    });
}

/** Called when the list of detected wallets changes. */
export function onWalletsChanged(cb) {
  const a = on('register', cb), b = on('unregister', cb);
  return () => { a(); b(); };
}

export const address = () => state.account?.address || null;
export const walletName = () => state.wallet?.name || 'your wallet';
export const connected = () => !!state.account;

/** True when the wallet says which chains the account is on and mainnet is not one of them. */
export function wrongNetwork() {
  const ch = state.account?.chains;
  return !!(ch && ch.length && !ch.includes(CHAIN));
}

/** Subscribe to connect / disconnect / account change. cb(address|null). Returns unsubscribe. */
export function onWallet(cb) {
  subs.add(cb);
  return () => subs.delete(cb);
}
const emit = () => subs.forEach((cb) => { try { cb(address()); } catch (e) { console.error(e); } });

let offEvents = null;
function attach(wallet, account) {
  if (offEvents) { offEvents(); offEvents = null; }
  state.wallet = wallet;
  state.account = account || null;
  if (wallet && wallet.features[EVENTS]) {
    offEvents = wallet.features[EVENTS].on('change', ({ accounts }) => {
      if (!accounts) return;
      state.account = accounts[0] || null;
      if (!state.account) { state.wallet = null; forget(); }
      emit();
    });
  }
  emit();
}

const remember = (name) => { try { localStorage.setItem(KEY, name); } catch {} };
const forget = () => { try { localStorage.removeItem(KEY); } catch {} };

const isCancel = (e) => {
  const m = String(e?.message || e || '').toLowerCase();
  return e?.code === 4001 || /reject|cancel|denied|declined|closed/.test(m);
};

export async function connect(wallet) {
  try {
    const { accounts } = await wallet.features[CONNECT].connect();
    const acc = accounts?.[0] || wallet.accounts?.[0];
    if (!acc) throw new WalletError(`${wallet.name} did not share an account.`);
    remember(wallet.name);
    attach(wallet, acc);
    return acc.address;
  } catch (e) {
    if (e instanceof WalletError) throw e;
    if (isCancel(e)) throw new WalletError('You cancelled in the wallet.', { cancelled: true });
    throw new WalletError(`${wallet.name} could not connect: ${e?.message || 'unknown error'}`);
  }
}

export async function disconnect() {
  const w = state.wallet;
  attach(null, null);
  forget();
  try { await w?.features?.[DISCONNECT]?.disconnect(); } catch {}
}

/** Reconnects silently to the wallet used last time, if it allows that. */
export async function autoConnect() {
  let name;
  try { name = localStorage.getItem(KEY); } catch {}
  if (!name) return;
  const tryIt = async () => {
    const w = wallets().find((x) => x.name === name);
    if (!w || state.account) return !!w;
    try {
      const { accounts } = await w.features[CONNECT].connect({ silent: true });
      if (accounts?.[0]) attach(w, accounts[0]);
    } catch {}
    return true;
  };
  if (await tryIt()) return;
  const off = onWalletsChanged(async () => { if (await tryIt()) off(); });
  setTimeout(off, 4000);
}

/** Signs a serialized transaction (wire bytes). Returns the signed wire bytes. */
export async function signTransaction(bytes) {
  if (!state.account) throw new WalletError('Connect a wallet first.');
  try {
    const [out] = await state.wallet.features[SIGN_TX].signTransaction({ account: state.account, transaction: bytes, chain: CHAIN });
    return out.signedTransaction;
  } catch (e) {
    if (isCancel(e)) throw new WalletError('You cancelled in the wallet.', { cancelled: true });
    throw new WalletError(`${walletName()} could not sign: ${e?.message || 'unknown error'}`);
  }
}

/** Signs a message (SIWS). Returns { signature, signedMessage }. */
export async function signMessage(bytes) {
  if (!state.account) throw new WalletError('Connect a wallet first.');
  const f = state.wallet.features[SIGN_MSG];
  if (!f) throw new WalletError(`${walletName()} can't sign messages.`);
  try {
    const [out] = await f.signMessage({ account: state.account, message: bytes });
    return out;
  } catch (e) {
    if (isCancel(e)) throw new WalletError('You cancelled in the wallet.', { cancelled: true });
    throw new WalletError(`${walletName()} could not sign: ${e?.message || 'unknown error'}`);
  }
}
