import test from 'node:test';
import assert from 'node:assert/strict';
import { fundingDue } from './perpopt.ts';

test('floor and ceil agree on whole units', () => {
  assert.equal(fundingDue(12_000_000n, 10_000_000n, 5_000_000n, 86_400), 100_000n);
  assert.equal(fundingDue(12_000_000n, 10_000_000n, 5_000_000n, 86_400, true), 100_000n);
});

test('ceil rounds a fraction up, floor down, like the program at settle', () => {
  assert.equal(fundingDue(12_000_000n, 10_000_000n, 5_000_000n, 1), 1n);
  assert.equal(fundingDue(12_000_000n, 10_000_000n, 5_000_000n, 1, true), 2n);
});

test('no time value or no time owes nothing, rounded either way', () => {
  assert.equal(fundingDue(10_000_000n, 10_000_000n, 5_000_000n, 3600, true), 0n);
  assert.equal(fundingDue(12_000_000n, 10_000_000n, 5_000_000n, 0, true), 0n);
});
