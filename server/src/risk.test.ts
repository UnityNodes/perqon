// Pool limits, reservations and quote helpers on hand-built chain states. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { poolLimits, limitBreach, reserve, markUsed, holdingReservations, liveReservations, dropReservation, positionsToServe, type ChainState, type Reservation } from './risk.ts';
import { strikeList, strikeStep, parseSize, strikePerTokenOf } from './quotes.ts';
import { strikeUsdcOf } from './program.ts';

const MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
function state(o: { navStart?: bigint; lockedUsdc?: bigint; premiumPaid?: bigint; freeUsdc?: bigint; inventory?: bigint; written?: bigint } = {}): ChainState {
  return {
    slot: 1000, at: 0, configAddr: 'c', poolAddr: 'p', poolUsdcVault: 'v', poolUsdc: 0n,
    freeUsdc: o.freeUsdc ?? 500_000_000n,
    config: { strikeCapBps: 1000, strikeCapMin: 50_000_000n, lockedBps: 5000, premiumBudgetBps: 300 } as any,
    pool: { navStart: o.navStart ?? 1_000_000_000n, lockedUsdc: o.lockedUsdc ?? 0n, premiumPaidEpoch: o.premiumPaid ?? 0n } as any,
    markets: { [MINT]: { mint: MINT, address: 'm', poolTokenVault: 't', inventory: o.inventory ?? 2_00000000n, acct: { writtenCallsRaw: o.written ?? 0n } as any } },
  };
}
const needs = (o: Partial<Parameters<typeof limitBreach>[1]>) => ({ action: 2, mint: MINT, poolPays: 0n, locked: 0n, tokens: 0n, notional: 0n, seriesOpenNotional: 0n, ...o });

test('poolLimits: caps from nav_start and config bps', () => {
  const l = poolLimits(state(), []);
  assert.equal(l.strikeCap, 100_000_000n, '10% of 1000 USDC beats the 50 USDC minimum');
  assert.equal(l.lockedCap, 500_000_000n);
  assert.equal(l.premiumBudget, 30_000_000n);
  assert.equal(poolLimits(state({ navStart: 100_000_000n }), []).strikeCap, 50_000_000n, 'minimum applies on a small pool');
  assert.equal(poolLimits(state({ navStart: 0n }), []).lockedCap, 0n, 'nav_start 0: nothing can be locked');
});

test('limitBreach: each limit, in the program order, with the UI text', () => {
  const l = poolLimits(state(), []);
  assert.equal(limitBreach(l, needs({ notional: 100_000_001n }), 'NVDAx'), "The pool's limit for this strike is full.");
  assert.equal(limitBreach(l, needs({ notional: 60_000_000n, seriesOpenNotional: 50_000_000n }), 'NVDAx'), "The pool's limit for this strike is full.", 'aggregate per strike');
  assert.equal(limitBreach(l, needs({ action: 3, notional: 1n, locked: 500_000_001n }), 'NVDAx'), "The pool's limit for this strike is full.", 'locked cap');
  assert.equal(limitBreach(l, needs({ action: 0, notional: 1n, poolPays: 30_000_001n }), 'NVDAx'), 'The pool has paid its premium budget for this epoch.');
  assert.equal(limitBreach(poolLimits(state({ freeUsdc: 1_000_000n }), []), needs({ action: 1, notional: 1n, poolPays: 2_000_000n }), 'NVDAx'), "The pool doesn't have enough free USDC.");
  assert.equal(limitBreach(poolLimits(state({ freeUsdc: 10_000_000n }), []), needs({ action: 3, notional: 1n, locked: 20_000_000n }), 'NVDAx'), "The pool doesn't have enough free USDC.", 'a written put locks pool USDC');
  assert.equal(limitBreach(l, needs({ action: 2, notional: 1n, tokens: 2_00000001n }), 'NVDAx'), 'Calls on NVDAx are sold out for this epoch.');
  assert.equal(limitBreach(l, needs({ action: 2, notional: 1n, tokens: 2_00000000n }), 'NVDAx'), null);
  assert.equal(limitBreach(l, needs({ action: 1, notional: 50_000_000n, poolPays: 1_000_000n }), 'NVDAx'), null);
});

function res(id: string, o: Partial<Reservation>): Reservation {
  return { id, wallet: 'w', ip: 'i', mint: MINT, action: 2, position: `pos-${id}`, until: 2_000, poolPays: 0n, walletPremium: 0n, locked: 0n, tokens: 0n, notional: 0n, series: 's', size: 0n, ...o };
}

test('reservations: a used quote holds capacity until the chain state shows it', () => {
  reserve(res('a', { tokens: 1_00000000n, until: Math.floor(Date.now() / 1000) + 45 }));
  reserve(res('b', { tokens: 50000000n, until: Math.floor(Date.now() / 1000) - 1 }));
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(holdingReservations(now, 10).map((r) => r.id), ['a'], 'expired quote b does not hold');
  markUsed('pos-a', 500);
  assert.deepEqual(holdingReservations(now, 499).map((r) => r.id), ['a'], 'filled at slot 500, state still at 499');
  assert.deepEqual(holdingReservations(now, 500).map((r) => r.id), [], 'state caught up: on-chain numbers include it');
  assert.equal(liveReservations(now).some((r) => r.id === 'a'), false, 'used quote is no longer live');
  const l = poolLimits(state(), holdingReservations(now, 499));
  assert.equal(l.inventory[MINT].reserved, 1_00000000n);
  dropReservation('a');
  dropReservation('b');
});

test('strikes on the Vita step grid within the band', () => {
  assert.equal(strikeStep(95), 1);
  assert.equal(strikeStep(150), 2.5);
  assert.equal(strikeStep(250), 5);
  assert.equal(strikeStep(450), 10);
  const s = strikeList(150, 0.125);
  assert.equal(s[0], 132.5);
  assert.equal(s[s.length - 1], 167.5);
  assert.ok(s.every((k, i) => i === 0 || Math.abs(k - s[i - 1] - 2.5) < 1e-9));
});

test('parseSize: 0.01 token steps, raw units with 8 decimals', () => {
  assert.equal(parseSize('0.05'), 5_000_000n);
  assert.equal(parseSize(1), 100_000_000n);
  assert.equal(parseSize(undefined, '3000000'), 3_000_000n);
  assert.throws(() => parseSize('0.015'), /steps of 0.01/);
  assert.throws(() => parseSize(undefined, '1500000'), /steps of 0.01/);
  assert.throws(() => parseSize('-1'), /positive/);
  assert.throws(() => parseSize(undefined, '1e9'), /integer/);
});

test('strike per token includes the multiplier; strike_usdc floors', () => {
  const spt = strikePerTokenOf(165, 1.0028200945446666);
  assert.equal(spt, 165_465_316n);
  assert.equal(strikeUsdcOf(spt, 5_000_000n), 8_273_265n);
});

test('positionsToServe: the keeper scans positions only while the pool counts some (Open + Exercised)', () => {
  const st = (openPositions: number) => ({ ...state(), pool: { ...state().pool, openPositions } }) as ChainState;
  assert.equal(positionsToServe(st(0)), false, 'nothing open: the two getProgramAccounts calls can wait');
  assert.equal(positionsToServe(st(1)), true);
  assert.equal(positionsToServe(st(40)), true);
});
