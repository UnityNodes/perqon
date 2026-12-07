// node --test test/
// Display helpers of lib/format.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sol } from '../src/lib/format.js';

test('sol: lamports to a short SOL amount (4 decimals at most, no trailing zeros)', () => {
  assert.equal(sol(0), '0');
  assert.equal(sol(1_000_000_000), '1');
  assert.equal(sol(450_000_000), '0.45');
  assert.equal(sol(1_234_567_890), '1.2346');
  assert.equal(sol(10_000), '<0.0001'); // 0.00001 SOL: below the shown precision, but not zero
});

test('sol: a missing balance is not zero', () => {
  assert.equal(sol(null), null);
  assert.equal(sol(undefined), null);
});
