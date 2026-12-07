// Pool state read from chain (Config, Pool, Markets, vault balances) every CHAIN_REFRESH_S seconds (5 by default), the 45 s
// quote reservations, and the limits a new quote must fit in (docs/03_ПУЛ.md §11, program/INTERFACE.md "Rules").
import { MARKETS, PROGRAM_ID, CHAIN_REFRESH_S } from './config.ts';
import { getMultipleAccounts, tokenAmount } from './rpc.ts';
import {
  findConfig, findPool, findMarket, usdcAta, xstockAta, decodeConfig, decodePool, decodeMarket,
  type ConfigAcct, type PoolAcct, type MarketAcct,
} from './program.ts';

export type MarketChain = { mint: string; address: string; acct: MarketAcct | null; poolTokenVault: string; inventory: bigint };
export type ChainState = {
  slot: number;
  at: number; // unix seconds of the read
  configAddr: string;
  poolAddr: string;
  config: ConfigAcct;
  pool: PoolAcct;
  poolUsdcVault: string;
  poolUsdc: bigint;
  /** vault − pending − claimable − junior_pending − junior_claimable (INTERFACE.md), floored at 0 */
  freeUsdc: bigint;
  markets: Record<string, MarketChain>;
};

let state: ChainState | null = null;
export const chainHealth = { okAt: 0, error: '' as string, missing: [] as string[] };

export async function refreshChain(): Promise<ChainState | null> {
  try {
    const configAddr = await findConfig();
    const poolAddr = await findPool();
    const poolUsdcVault = await usdcAta(poolAddr);
    const mk = await Promise.all(MARKETS.filter((m) => m.options).map(async (m) => ({ mint: m.mint, address: await findMarket(m.mint), vault: await xstockAta(poolAddr, m.mint) })));
    const addrs = [configAddr, poolAddr, poolUsdcVault, ...mk.map((m) => m.address), ...mk.map((m) => m.vault)];
    const { slot, values } = await getMultipleAccounts(addrs);
    const missing: string[] = [];
    if (!values[0] || values[0].owner !== PROGRAM_ID) missing.push(`config ${configAddr}`);
    if (!values[1] || values[1].owner !== PROGRAM_ID) missing.push(`pool ${poolAddr}`);
    chainHealth.missing = missing;
    if (missing.length) {
      chainHealth.error = `Program accounts not found at ${PROGRAM_ID}: ${missing.join(', ')}. The program is not deployed or not initialized.`;
      state = null;
      return null;
    }
    const config = decodeConfig(values[0]!.data);
    const pool = decodePool(values[1]!.data);
    const poolUsdc = tokenAmount(values[2]);
    const markets: Record<string, MarketChain> = {};
    mk.forEach((m, i) => {
      const a = values[3 + i];
      const v = values[3 + mk.length + i];
      markets[m.mint] = { mint: m.mint, address: m.address, acct: a && a.owner === PROGRAM_ID ? decodeMarket(a.data) : null, poolTokenVault: m.vault, inventory: tokenAmount(v) };
    });
    const reserved = pool.pendingUsdc + pool.claimableUsdc + pool.juniorPending + pool.juniorClaimable;
    state = {
      slot, at: Math.floor(Date.now() / 1000), configAddr, poolAddr, config, pool, poolUsdcVault, poolUsdc,
      freeUsdc: poolUsdc > reserved ? poolUsdc - reserved : 0n, markets,
    };
    chainHealth.okAt = state.at;
    chainHealth.error = '';
    return state;
  } catch (e: any) {
    chainHealth.error = `Chain read failed: ${e.message}`;
    return state;
  }
}

/** Latest chain state if read within `maxAgeS`. */
export function chainState(maxAgeS = 60): ChainState | null {
  if (!state) return null;
  return Math.floor(Date.now() / 1000) - state.at <= maxAgeS ? state : null;
}

/**
 * `pool.open_positions` counts every position that is Open or Exercised (a fill adds one; close, settle and collect remove one;
 * the roll itself requires it to be 0). With 0 the keeper has no position to exercise, settle, collect or note, so it can skip
 * its two getProgramAccounts calls (10 credits each on Helius) for that minute.
 */
export const positionsToServe = (st: ChainState): boolean => st.pool.openPositions > 0;

let started = false;
export async function startChain() {
  if (started) return;
  started = true;
  await refreshChain();
  setInterval(refreshChain, CHAIN_REFRESH_S * 1000).unref();
}

/* ---------------- reservations ---------------- */
export type Reservation = {
  id: string; // quote_id hex
  wallet: string;
  ip: string;
  mint: string;
  action: number;
  position: string;
  until: number; // valid_until
  /** premium − fee the pool pays (user sells, or user closes a held option) */
  poolPays: bigint;
  /** gross premium counted toward the wallet's 24 h limit (user sells only) */
  walletPremium: bigint;
  /** strike_usdc the pool locks (pool writes) */
  locked: bigint;
  /** pool xStock inventory used (pool writes a call) */
  tokens: bigint;
  /** notional for the per-strike cap */
  notional: bigint;
  series: string; // mint:expiry:strike-per-share cents
  usedSlot?: number;
  replaced?: boolean;
  size: bigint;
  out?: any;
};
const reservations = new Map<string, Reservation>();
const byPosition = new Map<string, string>();

export function reserve(r: Reservation) {
  reservations.set(r.id, r);
  byPosition.set(r.position, r.id);
  prune();
}
export const getReservation = (id: string) => reservations.get(id);
export function dropReservation(id: string) {
  const r = reservations.get(id);
  if (r) byPosition.delete(r.position);
  reservations.delete(id);
}
/** Called by the indexer when a Fill/Close for this position lands at `slot`. */
export function markUsed(position: string, slot: number) {
  const id = byPosition.get(position);
  const r = id ? reservations.get(id) : undefined;
  if (r) r.usedSlot = slot;
}
function prune() {
  const now = Math.floor(Date.now() / 1000);
  for (const [k, r] of reservations) if (r.until < now - 600) dropReservation(k);
}

/** Reservations that still hold pool capacity: unused and not expired, or used but not yet visible in the chain state. */
export function holdingReservations(now = Math.floor(Date.now() / 1000), stateSlot = state?.slot ?? 0): Reservation[] {
  return [...reservations.values()].filter((r) => (r.usedSlot !== undefined ? stateSlot < r.usedSlot : r.until >= now));
}
/** Live (unused, unexpired) quotes, for the per-wallet count and the 24 h premium limit. */
export function liveReservations(now = Math.floor(Date.now() / 1000)): Reservation[] {
  return [...reservations.values()].filter((r) => r.usedSlot === undefined && r.until >= now);
}

/* ---------------- limits ---------------- */
const bps = (x: bigint, b: number) => (x * BigInt(b)) / 10_000n;
const sum = (rs: Reservation[], f: (r: Reservation) => bigint) => rs.reduce((a, r) => a + f(r), 0n);

export type PoolLimits = {
  navStart: bigint;
  strikeCap: bigint;
  lockedCap: bigint; lockedUsed: bigint; lockedReserved: bigint;
  premiumBudget: bigint; premiumPaid: bigint; premiumReserved: bigint;
  freeUsdc: bigint; usdcReserved: bigint;
  inventory: Record<string, { total: bigint; reserved: bigint; written: bigint }>;
};

/** Pool limits from the chain state minus what live quotes hold. Pure: tests call it with built states. */
export function poolLimits(st: ChainState, holding: Reservation[]): PoolLimits {
  const c = st.config, p = st.pool;
  const strikeCapBps = bps(p.navStart, c.strikeCapBps);
  const inventory: PoolLimits['inventory'] = {};
  for (const [mint, m] of Object.entries(st.markets)) {
    inventory[mint] = { total: m.inventory, reserved: sum(holding.filter((r) => r.mint === mint), (r) => r.tokens), written: m.acct?.writtenCallsRaw ?? 0n };
  }
  return {
    navStart: p.navStart,
    strikeCap: strikeCapBps > c.strikeCapMin ? strikeCapBps : c.strikeCapMin,
    lockedCap: bps(p.navStart, c.lockedBps), lockedUsed: p.lockedUsdc, lockedReserved: sum(holding, (r) => r.locked),
    premiumBudget: bps(p.navStart, c.premiumBudgetBps), premiumPaid: p.premiumPaidEpoch,
    premiumReserved: sum(holding.filter((r) => r.action === 0 || r.action === 1), (r) => r.poolPays),
    freeUsdc: st.freeUsdc,
    usdcReserved: sum(holding, (r) => r.poolPays + (r.action === 3 ? r.locked : 0n)),
    inventory,
  };
}

export type NewQuoteNeeds = { action: number; mint: string; poolPays: bigint; locked: bigint; tokens: bigint; notional: bigint; seriesOpenNotional: bigint };
/** First limit the new quote breaks, as the text the user sees, or null. Mirrors the program's checks plus the per-strike aggregate. */
export function limitBreach(l: PoolLimits, n: NewQuoteNeeds, ticker: string): string | null {
  if (n.notional > l.strikeCap) return "The pool's limit for this strike is full.";
  if (n.seriesOpenNotional + n.notional > l.strikeCap) return "The pool's limit for this strike is full.";
  const poolWrites = n.action === 2 || n.action === 3;
  const poolBuys = n.action === 0 || n.action === 1;
  if (poolWrites && l.lockedUsed + l.lockedReserved + n.locked > l.lockedCap) return "The pool's limit for this strike is full.";
  if (poolBuys && l.premiumPaid + l.premiumReserved + n.poolPays > l.premiumBudget) return 'The pool has paid its premium budget for this epoch.';
  const usdcNeed = n.poolPays + (n.action === 3 ? n.locked : 0n);
  if (usdcNeed > 0n && l.usdcReserved + usdcNeed > l.freeUsdc) return "The pool doesn't have enough free USDC.";
  if (n.action === 2) {
    const inv = l.inventory[n.mint];
    if (!inv || inv.total - inv.reserved < n.tokens) return `Calls on ${ticker} are sold out for this epoch.`;
  }
  return null;
}
