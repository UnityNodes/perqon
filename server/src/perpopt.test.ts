import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intrinsicPt, strikeUsdcOf, fundingDue } from './perpopt.ts';

// These mirror the on-chain program's pure math (program/src/perp.rs: intrinsic_pt,
// usdc_of, funding_due) so the numbers the server shows the holder match what the
// program will enforce. The expected values are the ones asserted in the LiteSVM test
// `perp_open_fund_settle` (program/tests/vita.rs): a perpetual call, strike 150,
// cap 50 USDC/token, size 0.05 token (5_000_000 raw, 1.0 = 1e8). USDC is 6 dp.
const U = 1_000_000n; // 1.0 USDC
const strike = 150n * U, cap = 50n * U, size = 5_000_000n;

test('intrinsic_pt: max(0, spot-strike) capped at cap', () => {
  assert.equal(intrinsicPt(160n * U, strike, cap), 10n * U); // spot 160 -> 10
  assert.equal(intrinsicPt(170n * U, strike, cap), 20n * U); // spot 170 -> 20
  assert.equal(intrinsicPt(210n * U, strike, cap), cap); // spot 210 -> 60, capped to 50
  assert.equal(intrinsicPt(140n * U, strike, cap), 0n); // below strike -> 0
  assert.equal(intrinsicPt(strike, strike, cap), 0n); // at the money -> 0
});

test('strike_usdc = per_token * size / 1e8 (reserve and payout)', () => {
  assert.equal(strikeUsdcOf(cap, size), 2_500_000n); // reserve = cap*size = 2.5 USDC
  assert.equal(strikeUsdcOf(20n * U, size), 1_000_000n); // payout at spot 170 = 1.0 USDC
  assert.equal(strikeUsdcOf(0n, size), 0n);
});

test('funding_due = extrinsic * size/1e8 * dt / (1e8-scaled period)', () => {
  // spot 160 (intrinsic 10), mark 12 -> extrinsic 2 USDC/token; one day, size 0.05 -> 0.1 USDC
  assert.equal(fundingDue(12n * U, 10n * U, size, 86_400), 100_000n);
  // at the money, mark 12 (intrinsic 0) -> extrinsic 12 -> 0.6 USDC/day
  assert.equal(fundingDue(12n * U, 0n, size, 86_400), 600_000n);
  // half a day is half the funding
  assert.equal(fundingDue(12n * U, 10n * U, size, 43_200), 50_000n);
});

test('funding_due never negative: mark below intrinsic, or no time, pays nothing', () => {
  assert.equal(fundingDue(8n * U, 10n * U, size, 86_400), 0n); // mark < intrinsic (deep ITM)
  assert.equal(fundingDue(12n * U, 10n * U, size, 0), 0n); // dt 0
  assert.equal(fundingDue(12n * U, 10n * U, size, -5), 0n); // negative dt
});
