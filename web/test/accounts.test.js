// node --test test/
// Hand-built account buffers at the INTERFACE.md offsets, decoded by lib/accounts.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getAddressDecoder } from '@solana/kit';
import * as acc from '../src/lib/accounts.js';

const dec = getAddressDecoder();
const keyBytes = (n) => new Uint8Array(32).fill(n);
const key = (n) => dec.decode(keyBytes(n));

function buf(size) {
  const b = new Uint8Array(size);
  const v = new DataView(b.buffer);
  const w = {
    b,
    u8: (o, x) => (v.setUint8(o, x), w),
    u16: (o, x) => (v.setUint16(o, x, true), w),
    u32: (o, x) => (v.setUint32(o, x, true), w),
    u64: (o, x) => (v.setBigUint64(o, BigInt(x), true), w),
    i64: (o, x) => (v.setBigInt64(o, BigInt(x), true), w),
    f64: (o, x) => (v.setFloat64(o, x, true), w),
    pk: (o, n) => (b.set(keyBytes(n), o), w),
    raw: (o, bytes) => (b.set(bytes, o), w),
  };
  return w;
}

test('Config (208)', () => {
  const w = buf(208)
    .u8(0, 1).u8(1, 254).u8(2, 1).u8(3, 5)
    .u16(4, 500).u16(6, 6000).u16(8, 500).u16(10, 1000).u16(12, 5)
    .pk(16, 1).pk(48, 2).pk(80, 3).pk(112, 4)
    .u64(144, 100e6).u64(152, 1000e6).u64(160, 100e6).u64(168, 200e6)
    .i64(176, 3600).i64(184, 900).i64(192, 900).i64(200, 86400);
  const c = acc.decodeConfig(w.b);
  assert.equal(c.bump, 254);
  assert.equal(c.deskPaused, true);
  assert.equal(c.marketCount, 5);
  assert.equal(c.feeBps, 500);
  assert.equal(c.lockedBps, 6000);
  assert.equal(c.premiumBudgetBps, 500);
  assert.equal(c.strikeCapBps, 1000);
  assert.equal(c.seniorRatio, 5);
  assert.equal(c.admin, key(1));
  assert.equal(c.quoter, key(2));
  assert.equal(c.operator, key(3));
  assert.equal(c.usdcMint, key(4));
  assert.equal(c.strikeCapMin, 100_000_000n);
  assert.equal(c.seniorCapTotal, 1_000_000_000n);
  assert.equal(c.seniorCapWallet, 100_000_000n);
  assert.equal(c.rebalanceCap, 200_000_000n);
  assert.equal(c.exerciseWindowS, 3600);
  assert.equal(c.minTenorS, 900);
  assert.equal(c.closeCutoffS, 900);
  assert.equal(c.pauseGraceS, 86400);
});

test('Market (112)', () => {
  const w = buf(112).u8(0, 2).u8(1, 250).u8(2, 1).u8(3, 8).u8(4, 3).pk(8, 5).pk(40, 6)
    .u64(72, 1_000_000).u64(80, 10_000_000).u64(88, 30_000_000).u64(96, 45_000_000).u64(104, 151_690_000);
  const m = acc.decodeMarket(w.b);
  assert.equal(m.enabled, true);
  assert.equal(m.decimals, 8);
  assert.equal(m.index, 3);
  assert.equal(m.mint, key(5));
  assert.equal(m.poolVault, key(6));
  assert.equal(m.minSizeRaw, 1_000_000n);
  assert.equal(m.maxSizeRaw, 10_000_000n);
  assert.equal(m.writtenCallsRaw, 30_000_000n);
  assert.equal(m.oiRaw, 45_000_000n);
  assert.equal(m.lastRollPrice, 151_690_000n);
});

test('Position (264)', () => {
  const qid = Uint8Array.from({ length: 16 }, (_, i) => 100 + i);
  const w = buf(264)
    .u8(0, 3).u8(1, 253).u8(2, 2).u8(3, 1).u8(4, 1).u8(5, 1).u8(6, 1)
    .raw(8, qid).pk(24, 7).pk(56, 8).pk(88, 9).pk(120, 10)
    .u64(152, 165_465_000).u64(160, 5_000_000).u64(168, 8_273_250).i64(176, 1_765_224_000)
    .u64(184, 204_500).u64(192, 0).u64(200, 5_000_000).u32(208, 2)
    .i64(216, 1_765_000_000).i64(224, 1_765_224_100).i64(232, 0).i64(240, 0).i64(248, 0)
    .f64(256, 1.0028201);
  const p = acc.decodePosition(w.b);
  assert.equal(p.action, 2);
  assert.equal(p.actionName, 'UserBuysCall');
  assert.equal(p.isCall, true);
  assert.equal(p.poolIsWriter, true);
  assert.equal(p.userHolds, true);
  assert.equal(p.state, 1);
  assert.equal(p.stateName, 'Exercised');
  assert.equal(p.pauseSeen, true);
  assert.deepEqual(p.quoteId, qid);
  assert.equal(p.mint, key(7));
  assert.equal(p.user, key(8));
  assert.equal(p.tokenVault, key(9));
  assert.equal(p.usdcVault, key(10));
  assert.equal(p.strikePerToken, 165_465_000n);
  assert.equal(p.sizeRaw, 5_000_000n);
  assert.equal(p.strikeUsdc, 8_273_250n);
  assert.equal(acc.strikeUsdc(p.strikePerToken, p.sizeRaw), 8_273_250n);
  assert.equal(p.expiryTs, 1_765_224_000);
  assert.equal(p.premium, 204_500n);
  assert.equal(p.collateralRecorded, 5_000_000n);
  assert.equal(p.epoch, 2);
  assert.equal(p.openedTs, 1_765_000_000);
  assert.equal(p.exercisedTs, 1_765_224_100);
  assert.equal(p.multiplier, 1.0028201);
  assert.deepEqual(acc.sides(p), { holder: 'user', writer: 'pool' });
});

test('Pool (192)', () => {
  const w = buf(192)
    .u8(0, 4).u8(1, 252).u32(4, 2).i64(8, 1_764_968_400).i64(16, 1_765_573_200)
    .u64(24, 800e6).u64(32, 810e6).u64(40, 200e6).u64(48, 1000e6).u64(56, 50e6).u64(64, 10e6)
    .u64(72, 5e6).u64(80, 0).u64(88, 0).u64(96, 0).u64(104, 410e6).u64(112, 6.2e6)
    .u64(120, 12.41e6).u64(128, 3.12e6).u64(136, 1_012_400_000_000).u32(144, 3).u64(152, 17).pk(160, 11);
  const p = acc.decodePool(w.b);
  assert.equal(p.epoch, 2);
  assert.equal(p.epochStartTs, 1_764_968_400);
  assert.equal(p.epochEndTs, 1_765_573_200);
  assert.equal(p.seniorShares, 800_000_000n);
  assert.equal(p.seniorNav, 810_000_000n);
  assert.equal(p.juniorNav, 200_000_000n);
  assert.equal(p.navStart, 1_000_000_000n);
  assert.equal(p.pendingUsdc, 50_000_000n);
  assert.equal(p.withdrawSharesPending, 10_000_000n);
  assert.equal(p.claimableUsdc, 5_000_000n);
  assert.equal(p.lockedUsdc, 410_000_000n);
  assert.equal(p.premiumPaidEpoch, 6_200_000n);
  assert.equal(p.premiumInEpoch, 12_410_000n);
  assert.equal(p.feesInEpoch, 3_120_000n);
  assert.equal(p.sharePriceE12, 1_012_400_000_000n);
  assert.equal(p.openPositions, 3);
  assert.equal(p.totalPositions, 17n);
  assert.equal(p.usdcVault, key(11));
});

test('Member (88) and Epoch (184)', () => {
  const m = acc.decodeMember(
    buf(88).u8(0, 5).u32(4, 1).pk(8, 12).u64(40, 49_390_000).u64(48, 50_000_000).u64(56, 0).u64(64, 0).u64(72, 100_000_000).u64(80, 0).b,
  );
  assert.equal(m.pendingEpoch, 1);
  assert.equal(m.owner, key(12));
  assert.equal(m.shares, 49_390_000n);
  assert.equal(m.pendingDeposit, 50_000_000n);
  assert.equal(m.depositedTotal, 100_000_000n);

  const hash = Uint8Array.from({ length: 32 }, (_, i) => i);
  const e = acc.decodeEpoch(
    buf(184).u8(0, 6).u32(4, 1).i64(8, 100).i64(16, 200).i64(24, 210)
      .u64(32, 1000e6).u64(40, 1001.4e6).u64(48, 200e6).u64(56, 800e6).u64(64, 200.28e6).u64(72, 801.12e6)
      .i64(80, -1_400_000).u64(88, 1_001_400_000_000).u64(96, 50e6).u64(104, 49_930_000).u64(112, 0).u64(120, 0)
      .u64(128, 14e6).u64(136, 9.5e6).u64(144, 3.1e6).raw(152, hash).b,
  );
  assert.equal(e.epoch, 1);
  assert.equal(e.rolledTs, 210);
  assert.equal(e.navStart, 1_000_000_000n);
  assert.equal(e.navEnd, 1_001_400_000n);
  assert.equal(e.result, -1_400_000n, 'result is signed');
  assert.equal(e.sharePriceE12, 1_001_400_000_000n);
  assert.equal(e.feesIn, 3_100_000n);
  assert.deepEqual(e.pricesHash, hash);
});

test('decoders reject wrong size or tag', () => {
  assert.throws(() => acc.decodePool(new Uint8Array(191)), /192/);
  assert.throws(() => acc.decodePool(buf(192).u8(0, 3).b), /tag/);
  assert.equal(acc.decodeAny(buf(88).u8(0, 5).b).kind, 'Member');
  assert.equal(acc.decodeAny(buf(87).u8(0, 5).b), null);
});

test('memberView converts pending amounts at the queued epoch price', () => {
  const pool = { epoch: 3, sharePriceE12: 1_010_000_000_000n };
  const member = { pendingEpoch: 2, shares: 10_000_000n, pendingDeposit: 50_000_000n, pendingWithdrawShares: 4_000_000n, claimable: 0n };
  const rec = { epoch: 2, sharePriceE12: 1_250_000_000_000n };
  const v = acc.memberView(member, pool, rec);
  assert.equal(v.converted, true);
  const kept = acc.WITHDRAW_MOVES_SHARES ? 10_000_000n : 6_000_000n;
  assert.equal(v.shares, kept + 40_000_000n); // 50 USDC at 1.25
  assert.equal(v.claimable, 5_000_000n); // 4 shares at 1.25
  assert.equal(v.pendingDeposit, 0n);
  assert.equal(v.valueAtLastRoll, (v.shares * 1_010_000_000_000n) / 1_000_000_000_000n);
  // same epoch: nothing converts yet
  const same = acc.memberView({ ...member, pendingEpoch: 3 }, pool, null);
  assert.equal(same.converted, false);
  assert.equal(same.pendingDeposit, 50_000_000n);
});

test('share math', () => {
  assert.equal(acc.sharesToUsdc(49_390_000n, 1_012_400_000_000n), 50_002_436n);
  assert.equal(acc.usdcToShares(50_000_000n, 1_000_000_000_000n), 50_000_000n);
});

// program/src/pool.rs pool_deposit: wallet <= senior_cap_wallet, senior <= senior_cap_total, and
// senior <= senior_ratio x (junior_nav + junior_pending). The page must offer exactly the room the program allows.
test('depositRoom counts the team tranche that is still pending, like the program does', () => {
  const pool = { seniorNav: 0n, pendingUsdc: 0n, juniorNav: 1000n, juniorPending: 500n };
  const config = { seniorRatio: 5, seniorCapTotal: 1_000_000n, seniorCapWallet: 100_000n };
  assert.equal(acc.depositRoom(pool, config, 0n).poolRoom, 7500n); // 5 x (1000 + 500)
  assert.equal(acc.depositRoom({ ...pool, juniorPending: 0n }, config, 0n).poolRoom, 5000n);
});

test('depositRoom: total cap, senior already in the pool, wallet cap', () => {
  const config = { seniorRatio: 5, seniorCapTotal: 6000n, seniorCapWallet: 100_000n };
  const pool = { seniorNav: 2000n, pendingUsdc: 500n, juniorNav: 10_000n, juniorPending: 0n };
  assert.equal(acc.depositRoom(pool, config, 0n).poolRoom, 3500n); // 6000 total cap minus 2500 used
  assert.equal(acc.depositRoom(pool, { ...config, seniorCapWallet: 800n }, 300n).walletRoom, 500n);
  assert.equal(acc.depositRoom(pool, { ...config, seniorCapWallet: 800n }, 900n).walletRoom, 0n);
  assert.equal(acc.depositRoom({ ...pool, seniorNav: 90_000n }, config, 0n).poolRoom, 0n);
});
