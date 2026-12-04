// Minimal Solana JSON-RPC client over fetch. Reads go straight to the chain so the site
// shows real state even when the desk server is down.
import { RPC_URL } from './env.js';

export class RpcError extends Error {
  constructor(message, { code, data, unreachable } = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
    this.unreachable = !!unreachable;
  }
}

let nextId = 1;

export async function rpc(method, params = [], { timeout = 12000, url = RPC_URL } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout); // runs until the body is read: a node that sends headers and stalls must not hang the page
  try {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new RpcError("Can't reach Solana right now.", { unreachable: true });
    }
    if (res.status === 429) throw new RpcError('Solana RPC is rate limiting us. Try again in a moment.', { code: 429, unreachable: true });
    let j;
    try {
      j = await res.json();
    } catch {
      throw new RpcError("Can't reach Solana right now.", { unreachable: true });
    }
    if (j.error) throw new RpcError(j.error.message || 'RPC error', { code: j.error.code, data: j.error.data });
    return j.result;
  } finally {
    clearTimeout(t);
  }
}

const b64ToBytes = (s) => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
export const bytesToB64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
export { b64ToBytes };

/** Account data as bytes, or null when the account does not exist. */
export async function getAccount(address, commitment = 'confirmed') {
  const r = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment }]);
  if (!r || !r.value) return null;
  return { data: b64ToBytes(r.value.data[0]), owner: r.value.owner, lamports: r.value.lamports };
}

/** Many accounts at once (chunks of 100). Missing accounts come back as null. */
export async function getAccounts(addresses, commitment = 'confirmed') {
  const out = [];
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const r = await rpc('getMultipleAccounts', [chunk, { encoding: 'base64', commitment }]);
    for (const v of r.value) out.push(v ? { data: b64ToBytes(v.data[0]), owner: v.owner, lamports: v.lamports } : null);
  }
  return out;
}

/** getProgramAccounts with dataSize / memcmp filters. memcmp bytes are base58. */
export async function getProgramAccounts(programId, filters) {
  const r = await rpc('getProgramAccounts', [programId, { encoding: 'base64', commitment: 'confirmed', filters }], { timeout: 20000 });
  return (r || []).map((a) => ({ pubkey: a.pubkey, data: b64ToBytes(a.account.data[0]) }));
}

/**
 * Token accounts of an owner under one token program, summed per mint.
 * Returns Map<mint, { raw: bigint, decimals, accounts: [address] }>.
 */
export async function getTokenBalances(owner, programId) {
  const r = await rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const m = new Map();
  for (const a of r?.value || []) {
    const info = a.account?.data?.parsed?.info;
    if (!info) continue;
    const cur = m.get(info.mint) || { raw: 0n, decimals: info.tokenAmount.decimals, accounts: [] };
    cur.raw += BigInt(info.tokenAmount.amount);
    cur.accounts.push(a.pubkey);
    m.set(info.mint, cur);
  }
  return m;
}

/** Raw balance of one token account, or null if it does not exist. */
export async function getTokenAccountRaw(address) {
  try {
    const r = await rpc('getTokenAccountBalance', [address, { commitment: 'confirmed' }]);
    return r?.value ? BigInt(r.value.amount) : null;
  } catch (e) {
    if (e instanceof RpcError && !e.unreachable) return null; // "could not find account"
    throw e;
  }
}

export async function getSolBalance(owner) {
  const r = await rpc('getBalance', [owner, { commitment: 'confirmed' }]);
  return r?.value ?? 0;
}

export async function getLatestBlockhash() {
  const r = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  return { blockhash: r.value.blockhash, lastValidBlockHeight: BigInt(r.value.lastValidBlockHeight) };
}

export async function getBlockHeight() {
  return BigInt(await rpc('getBlockHeight', [{ commitment: 'confirmed' }]));
}

/** Recent priority fees (micro-lamports per CU) paid by transactions that wrote these accounts. */
export async function getRecentPrioritizationFees(accounts) {
  const r = await rpc('getRecentPrioritizationFees', [accounts.slice(0, 128)]);
  return (r || []).map((x) => x.prioritizationFee);
}

export async function simulate(b64) {
  const r = await rpc('simulateTransaction', [b64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }], { timeout: 20000 });
  return r.value; // { err, logs, unitsConsumed }
}

export async function sendRaw(b64) {
  return rpc('sendTransaction', [b64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 }], { timeout: 20000 });
}

export async function getSignatureStatus(sig) {
  const r = await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: false }]);
  return r?.value?.[0] || null;
}

export async function getSignaturesForAddress(address, limit = 20) {
  return (await rpc('getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }])) || [];
}
