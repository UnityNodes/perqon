import test from 'node:test';
import assert from 'node:assert/strict';
import { realizedVol, ivFor, ivMissing } from './vol.ts';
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

test('no IV without a fresh realized-vol estimate (floor alone does not quote)', () => {
  const nvda = MARKETS.find((m) => m.ticker === 'NVDA')!;
  assert.equal(nvda.ivFloor, 0.55);
  assert.equal(ivFor(nvda), null);
  assert.match(ivMissing(nvda)!, /no realized vol/);
});
