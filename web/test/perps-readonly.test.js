// node --test test/
// Phoenix perps run on Solana mainnet only. A devnet build still shows the live Phoenix markets, but the order
// ticket must say plainly why it is off, and never offer to build an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ordersOffReason, DEVNET_READONLY } from '../src/lib/perps.js';

test('ordersOffReason: devnet builds give the mainnet-only sentence, mainnet builds give nothing', () => {
  assert.equal(ordersOffReason('devnet'), DEVNET_READONLY);
  assert.match(DEVNET_READONLY, /mainnet/i);
  assert.match(DEVNET_READONLY, /devnet/i);
  assert.equal(ordersOffReason('mainnet'), '');
  assert.equal(ordersOffReason(undefined), '');
});
