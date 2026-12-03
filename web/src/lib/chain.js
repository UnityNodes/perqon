// Reads of the Vita program's accounts and of token balances, straight from Solana RPC.
import * as rpc from './rpc.js';
import { pdas, PROGRAMS, USDC_MINT, usdcAta, setErrorConfig } from './tx.js';
import { decodeConfig, decodePool, decodeMarket, decodePosition, decodeMember, decodeEpoch, SIZE } from './accounts.js';
import { getBase58Decoder } from '@solana/kit';

const b58dec = getBase58Decoder();

const cache = new Map();
function cached(key, ttlMs, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ttlMs) return c.p;
  const p = fn().catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { t: Date.now(), p });
  return p;
}
export const invalidate = (prefix = '') => {
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
};

/**
 * Config and Pool in one call. `deployed` is false while the program (or its Config)
 * does not exist on mainnet yet.
 */
export function loadCore({ fresh = false } = {}) {
  if (fresh) invalidate('core');
  return cached('core', 20000, async () => {
    const [cfgPda, poolPda] = await Promise.all([pdas.config(), pdas.pool()]);
    const [prog, cfg, pool] = await rpc.getAccounts([PROGRAMS.vita, cfgPda.address, poolPda.address]);
    const config = cfg ? decodeConfig(cfg.data) : null;
    const p = pool ? decodePool(pool.data) : null;
    if (config) setErrorConfig({ exerciseWindowS: Number(config.exerciseWindowS), minTenorS: Number(config.minTenorS), closeCutoffS: Number(config.closeCutoffS) });
    return {
      programExists: !!prog,
      deployed: !!(prog && config),
      config,
      pool: p,
      configAddress: cfgPda.address,
      poolAddress: poolPda.address,
    };
  });
}

/** Market accounts for a list of mints. Returns Map<mint, market|null>. */
export function loadMarkets(mints) {
  const key = 'markets:' + mints.join(',');
  return cached(key, 30000, async () => {
    const addrs = await Promise.all(mints.map(async (m) => (await pdas.market(m)).address));
    const accs = await rpc.getAccounts(addrs);
    const out = new Map();
    mints.forEach((m, i) => out.set(m, accs[i] ? { address: addrs[i], ...decodeMarket(accs[i].data) } : null));
    return out;
  });
}

/** Every Market account of the program (for the Desk limits table). */
export function loadAllMarkets() {
  return cached('allmarkets', 60000, async () => {
    const list = await rpc.getProgramAccounts(PROGRAMS.vita, [{ dataSize: SIZE.Market }]);
    return list.map((a) => ({ address: a.pubkey, ...decodeMarket(a.data) })).sort((a, b) => a.index - b.index);
  });
}

/** Positions where `wallet` is the user side. */
export async function loadPositions(wallet) {
  const list = await rpc.getProgramAccounts(PROGRAMS.vita, [{ dataSize: SIZE.Position }, { memcmp: { offset: 56, bytes: wallet } }]);
  return list.map((a) => ({ address: a.pubkey, ...decodePosition(a.data) })).sort((a, b) => b.openedTs - a.openedTs);
}

/** Open positions across all wallets (state byte at offset 5 = 0). */
export function loadOpenPositions() {
  return cached('openpos', 30000, async () => {
    const zero = b58dec.decode(Uint8Array.of(0));
    const list = await rpc.getProgramAccounts(PROGRAMS.vita, [{ dataSize: SIZE.Position }, { memcmp: { offset: 5, bytes: zero } }]);
    return list.map((a) => ({ address: a.pubkey, ...decodePosition(a.data) })).sort((a, b) => b.openedTs - a.openedTs);
  });
}

export async function loadPosition(address) {
  const a = await rpc.getAccount(address);
  return a ? { address, ...decodePosition(a.data) } : null;
}

export async function loadMember(owner) {
  const pda = await pdas.member(owner);
  const a = await rpc.getAccount(pda.address);
  return a ? { address: pda.address, ...decodeMember(a.data) } : null;
}

/** Epoch records n in [from, to] that exist, oldest first. */
export async function loadEpochs(from, to) {
  if (to < from) return [];
  const ns = [];
  for (let n = Math.max(0, from); n <= to; n++) ns.push(n);
  const addrs = await Promise.all(ns.map(async (n) => (await pdas.epoch(n)).address));
  const accs = await rpc.getAccounts(addrs);
  return accs.map((a, i) => (a ? { address: addrs[i], ...decodeEpoch(a.data) } : null)).filter(Boolean);
}

/** Wallet balances: SOL lamports, USDC raw, and xStock raw per mint (Token-2022). */
export async function loadBalances(owner) {
  const [sol, spl, t22] = await Promise.all([
    rpc.getSolBalance(owner),
    rpc.getTokenBalances(owner, PROGRAMS.token),
    rpc.getTokenBalances(owner, PROGRAMS.token2022),
  ]);
  return {
    sol,
    usdc: spl.get(USDC_MINT)?.raw ?? 0n,
    tokens: t22, // Map<mint, { raw, decimals }>
  };
}

/** USDC in the pool vault (raw). */
export async function poolUsdcBalance() {
  const pool = await pdas.pool();
  return rpc.getTokenAccountRaw(await usdcAta(pool.address));
}
