// Decoders for the Vita program accounts, byte for byte as program/INTERFACE.md describes them.
// Little-endian, tightly packed. u64 amounts come back as BigInt so nothing is rounded;
// timestamps (i64 seconds) come back as Number.
import { getAddressDecoder } from '@solana/kit';

const addrDec = getAddressDecoder();

export const TAG = { Config: 1, Market: 2, Position: 3, Pool: 4, Member: 5, Epoch: 6 };
export const SIZE = { Config: 208, Market: 112, Position: 264, Pool: 192, Member: 88, Epoch: 184 };

export const ACTIONS = ['UserSellsCall', 'UserSellsPut', 'UserBuysCall', 'UserBuysPut', 'Close'];
export const STATES = ['Open', 'Exercised', 'Settled', 'Expired', 'Closed'];

class Reader {
  constructor(bytes) {
    this.b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
  }
  u8(o) { return this.v.getUint8(o); }
  u16(o) { return this.v.getUint16(o, true); }
  u32(o) { return this.v.getUint32(o, true); }
  u64(o) { return this.v.getBigUint64(o, true); }
  i64(o) { return this.v.getBigInt64(o, true); }
  ts(o) { return Number(this.v.getBigInt64(o, true)); }
  f64(o) { return this.v.getFloat64(o, true); }
  pk(o) { return addrDec.decode(this.b.subarray(o, o + 32)); }
  bytes(o, n) { return this.b.slice(o, o + n); }
}

function open(bytes, kind) {
  const r = new Reader(bytes);
  if (r.b.length !== SIZE[kind]) throw new Error(`${kind}: expected ${SIZE[kind]} bytes, got ${r.b.length}`);
  if (r.u8(0) !== TAG[kind]) throw new Error(`${kind}: wrong tag ${r.u8(0)}`);
  return r;
}

export function decodeConfig(bytes) {
  const r = open(bytes, 'Config');
  return {
    bump: r.u8(1),
    deskPaused: r.u8(2) !== 0,
    marketCount: r.u8(3),
    feeBps: r.u16(4),
    lockedBps: r.u16(6),
    premiumBudgetBps: r.u16(8),
    strikeCapBps: r.u16(10),
    seniorRatio: r.u16(12),
    admin: r.pk(16),
    quoter: r.pk(48),
    operator: r.pk(80),
    usdcMint: r.pk(112),
    strikeCapMin: r.u64(144),
    seniorCapTotal: r.u64(152),
    seniorCapWallet: r.u64(160),
    rebalanceCap: r.u64(168),
    exerciseWindowS: r.ts(176),
    minTenorS: r.ts(184),
    closeCutoffS: r.ts(192),
    pauseGraceS: r.ts(200),
  };
}

export function decodeMarket(bytes) {
  const r = open(bytes, 'Market');
  return {
    bump: r.u8(1),
    enabled: r.u8(2) !== 0,
    decimals: r.u8(3),
    index: r.u8(4),
    mint: r.pk(8),
    poolVault: r.pk(40),
    minSizeRaw: r.u64(72),
    maxSizeRaw: r.u64(80),
    writtenCallsRaw: r.u64(88),
    oiRaw: r.u64(96),
    lastRollPrice: r.u64(104),
  };
}

export function decodePosition(bytes) {
  const r = open(bytes, 'Position');
  const action = r.u8(2);
  const state = r.u8(5);
  const poolIsWriter = r.u8(4) !== 0;
  return {
    bump: r.u8(1),
    action,
    actionName: ACTIONS[action] ?? `Unknown(${action})`,
    isCall: r.u8(3) !== 0,
    poolIsWriter,
    /** The user holds the option (bought it) when the pool is the writer. */
    userHolds: poolIsWriter,
    state,
    stateName: STATES[state] ?? `Unknown(${state})`,
    pauseSeen: r.u8(6) !== 0,
    quoteId: r.bytes(8, 16),
    mint: r.pk(24),
    user: r.pk(56),
    tokenVault: r.pk(88),
    usdcVault: r.pk(120),
    strikePerToken: r.u64(152),
    sizeRaw: r.u64(160),
    strikeUsdc: r.u64(168),
    expiryTs: r.ts(176),
    premium: r.u64(184),
    fee: r.u64(192),
    collateralRecorded: r.u64(200),
    epoch: r.u32(208),
    openedTs: r.ts(216),
    exercisedTs: r.ts(224),
    pauseTs: r.ts(232),
    resumeTs: r.ts(240),
    closedTs: r.ts(248),
    multBits: r.u64(256),
    multiplier: r.f64(256),
  };
}

export function decodePool(bytes) {
  const r = open(bytes, 'Pool');
  return {
    bump: r.u8(1),
    epoch: r.u32(4),
    epochStartTs: r.ts(8),
    epochEndTs: r.ts(16),
    seniorShares: r.u64(24),
    seniorNav: r.u64(32),
    juniorNav: r.u64(40),
    navStart: r.u64(48),
    pendingUsdc: r.u64(56),
    withdrawSharesPending: r.u64(64),
    claimableUsdc: r.u64(72),
    juniorPending: r.u64(80),
    juniorWithdrawPending: r.u64(88),
    juniorClaimable: r.u64(96),
    lockedUsdc: r.u64(104),
    premiumPaidEpoch: r.u64(112),
    premiumInEpoch: r.u64(120),
    feesInEpoch: r.u64(128),
    sharePriceE12: r.u64(136),
    openPositions: r.u32(144),
    totalPositions: r.u64(152),
    usdcVault: r.pk(160),
  };
}

export function decodeMember(bytes) {
  const r = open(bytes, 'Member');
  return {
    bump: r.u8(1),
    pendingEpoch: r.u32(4),
    owner: r.pk(8),
    shares: r.u64(40),
    pendingDeposit: r.u64(48),
    pendingWithdrawShares: r.u64(56),
    claimable: r.u64(64),
    depositedTotal: r.u64(72),
    withdrawnTotal: r.u64(80),
  };
}

export function decodeEpoch(bytes) {
  const r = open(bytes, 'Epoch');
  return {
    bump: r.u8(1),
    epoch: r.u32(4),
    startTs: r.ts(8),
    endTs: r.ts(16),
    rolledTs: r.ts(24),
    navStart: r.u64(32),
    navEnd: r.u64(40),
    juniorStart: r.u64(48),
    seniorStart: r.u64(56),
    juniorEnd: r.u64(64),
    seniorEnd: r.u64(72),
    result: r.i64(80),
    sharePriceE12: r.u64(88),
    depositsConverted: r.u64(96),
    sharesMinted: r.u64(104),
    withdrawShares: r.u64(112),
    withdrawUsdc: r.u64(120),
    premiumIn: r.u64(128),
    premiumPaid: r.u64(136),
    feesIn: r.u64(144),
    pricesHash: r.bytes(152, 32),
  };
}

/** Decodes any Vita account by its tag byte. Returns { kind, ...fields } or null. */
export function decodeAny(bytes) {
  if (!bytes || !bytes.length) return null;
  const kind = Object.keys(TAG).find((k) => TAG[k] === bytes[0]);
  if (!kind || bytes.length !== SIZE[kind]) return null;
  const fn = { Config: decodeConfig, Market: decodeMarket, Position: decodePosition, Pool: decodePool, Member: decodeMember, Epoch: decodeEpoch }[kind];
  return { kind, ...fn(bytes) };
}

/* ---------- math the client repeats off-chain (INTERFACE.md "Units", "Member") ---------- */

const E12 = 1_000_000_000_000n;

/**
 * INTERFACE.md does not say whether PoolRequestWithdraw takes the shares out of
 * member.shares at request time or only at the roll. We assume at request time (the
 * shares move into pending_withdraw_shares). Flip this if the program does it at the roll.
 */
export const WITHDRAW_MOVES_SHARES = true;

/** USDC (6 dp) value of senior shares (6 dp) at a share price scaled by 1e12. */
export const sharesToUsdc = (shares, sharePriceE12) => (shares * sharePriceE12) / E12;
/** Shares minted for a USDC deposit at a share price scaled by 1e12. */
export const usdcToShares = (usdc, sharePriceE12) => (sharePriceE12 === 0n ? 0n : (usdc * E12) / sharePriceE12);

/** strike_usdc = strike_per_token * size_raw / 1e8, floored, as the program computes it. */
export const strikeUsdc = (strikePerToken, sizeRaw) => (strikePerToken * sizeRaw) / 100_000_000n;

/**
 * What a member really has, after the lazy conversion the program would run on the next
 * member instruction: pending deposits become shares and pending withdrawals become
 * claimable USDC at the share price of the epoch they were queued in, once that epoch rolled.
 * `epochRec` is the Epoch record of member.pendingEpoch (or null if not rolled / not loaded).
 */
export function memberView(member, pool, epochRec) {
  const out = {
    shares: member.shares,
    pendingDeposit: member.pendingDeposit,
    pendingWithdrawShares: member.pendingWithdrawShares,
    claimable: member.claimable,
    converted: false,
  };
  const due = member.pendingEpoch < pool.epoch;
  if (due && epochRec && epochRec.epoch === member.pendingEpoch && epochRec.sharePriceE12 > 0n) {
    const px = epochRec.sharePriceE12;
    const kept = WITHDRAW_MOVES_SHARES ? member.shares : member.shares - member.pendingWithdrawShares;
    out.shares = kept + usdcToShares(member.pendingDeposit, px);
    out.claimable = member.claimable + sharesToUsdc(member.pendingWithdrawShares, px);
    out.pendingDeposit = 0n;
    out.pendingWithdrawShares = 0n;
    out.converted = true;
  }
  out.valueAtLastRoll = sharesToUsdc(out.shares, pool.sharePriceE12);
  out.needsEpochRecord = due;
  return out;
}

/** Holder and writer of a position, as INTERFACE.md defines them. */
export function sides(pos) {
  return pos.poolIsWriter ? { holder: 'user', writer: 'pool' } : { holder: 'pool', writer: 'user' };
}

/**
 * Room left for a senior deposit, as program/src/pool.rs pool_deposit checks it: the pool side is the smaller of
 * senior_cap_total and senior_ratio x (junior_nav + junior_pending), minus senior NAV and pending USDC; the wallet side
 * is senior_cap_wallet minus what the wallet already holds (`held`: its shares at the last roll plus its pending deposit).
 */
export function depositRoom(pool, config, held) {
  const capByJunior = BigInt(config.seniorRatio) * (pool.juniorNav + pool.juniorPending);
  const cap = config.seniorCapTotal < capByJunior ? config.seniorCapTotal : capByJunior;
  const used = pool.seniorNav + pool.pendingUsdc;
  return {
    poolRoom: cap > used ? cap - used : 0n,
    walletRoom: config.seniorCapWallet > held ? config.seniorCapWallet - held : 0n,
    walletCap: config.seniorCapWallet,
  };
}
