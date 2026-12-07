import test from 'node:test';
import assert from 'node:assert/strict';
import { realizedVol, ivFor, ivMissing, ivPair, twoSided } from './vol.ts';
import { deskPrice } from './pricing.ts';
import { MARKETS } from './config.ts';
import type { Bar } from './phoenix.ts';

const hourly = (n: number, step: (i: number) => number, t0 = 1_790_000_000): Bar[] => {
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    if (i) p *= Math.exp(step(i));
    return { time: t0 + i * 3600, open: p, high: p, low: p, close: p, markClose: p };
  });
};

test('realizedVol: annualised by bars actually returned', () => {
  const bars = hourly(201, (i) => (i % 2 ? 0.01 : -0.01)); // 200 returns of ±1%, mean 0
  const r = realizedVol(bars)!;
  const days = 200 / 24;
  const expected = Math.sqrt(((200 * 0.0001) / 199) * ((200 * 365) / days));
  assert.ok(Math.abs(r.rv - expected) < 1e-12);
  assert.equal(r.n, 200);
  // same returns spread over twice the time (gaps, e.g. weekends) -> fewer bars per year -> lower vol
  const sparse = bars.map((b, i) => ({ ...b, time: b.time + i * 3600 }));
  assert.ok(Math.abs(realizedVol(sparse)!.rv - expected / Math.SQRT2) < 1e-12);
});

test('realizedVol: under 100 bars is no estimate; markClose preferred over close', () => {
  assert.equal(realizedVol(hourly(99, () => 0.01)), null);
  assert.notEqual(realizedVol(hourly(100, () => 0.01)), null);
  const bars = hourly(150, (i) => (i % 2 ? 0.02 : -0.02)).map((b) => ({ ...b, close: 1 }));
  assert.ok(realizedVol(bars)!.rv > 0, 'close of 1 everywhere would give 0');
});

test('bipower vol ignores a single jump that inflates the classic estimate', () => {
  const calm = hourly(301, (i) => (i % 2 ? 0.01 : -0.01));
  const jumped = hourly(301, (i) => (i === 150 ? 0.16 : i % 2 ? 0.01 : -0.01));
  const a = realizedVol(calm)!, b = realizedVol(jumped)!;
  assert.ok(b.rv > a.rv * 1.3, 'the jump inflates classic vol'); // var 1e-4 -> ~1.86e-4
  assert.ok(Math.abs(b.bv - a.bv) / a.bv < 0.15, 'bipower barely moves');
});

test('pool buys at bipower vol, sells at max(classic x 1.15, floor); bid vol never above ask vol', () => {
  assert.deepEqual(ivPair(1.0, 0.9, 0.55), { ask: 1.15, bid: 0.9 });
  assert.deepEqual(ivPair(0.2, 0.18, 0.55), { ask: 0.55, bid: 0.18 });
  const p = ivPair(0.5, 0.7, null); // bipower above classic (can happen on short noisy windows)
  assert.ok(p.bid <= p.ask);
});

test('two-sided price: bid from the bid vol, ask from the ask vol', () => {
  const ctx = { session: 'open' as const, stale: false };
  const two = twoSided(160, 170, 2 / 365, 1.15, 0.9, true, ctx);
  assert.equal(two.bid, deskPrice(160, 170, 2 / 365, 0.9, true, ctx).bid);
  assert.equal(two.ask, deskPrice(160, 170, 2 / 365, 1.15, true, ctx).ask);
  assert.ok(two.bid < two.mark && two.mark < two.ask);
});

test('no IV without a fresh realized-vol estimate (floor alone does not quote)', () => {
  const nvda = MARKETS.find((m) => m.ticker === 'NVDA')!;
  assert.equal(nvda.ivFloor, 0.55);
  assert.equal(ivFor(nvda), null);
  assert.match(ivMissing(nvda)!, /no realized vol/);
});
