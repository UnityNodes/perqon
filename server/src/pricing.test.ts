import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bs, deskPrice, strikeGrid, premiumRaw } from './pricing.ts';

test('Black-Scholes matches a known value and put-call parity', () => {
  // S=100, K=100, T=1y, vol 20%, r=0 → call ≈ 7.966
  const c = bs(100, 100, 1, 0.2, true);
  assert.ok(Math.abs(c.price - 7.9656) < 0.01, `call ${c.price}`);
  const p = bs(100, 100, 1, 0.2, false);
  assert.ok(Math.abs(c.price - p.price - (100 - 100)) < 1e-9, 'parity with r=0');
  assert.ok(c.delta > 0.5 && c.delta < 0.56);
});

test('desk spread widens outside regular hours and stays ordered', () => {
  const open = deskPrice(160, 165, 7 / 365, 0.55, true, { session: 'open', stale: false });
  const closed = deskPrice(160, 165, 7 / 365, 0.55, true, { session: 'closed', stale: false });
  assert.ok(open.bid < open.mark && open.mark < open.ask);
  assert.ok(closed.ask - closed.bid > open.ask - open.bid);
  assert.ok(open.bid >= 0);
});

test('strike grid has 9 strikes centred on spot', () => {
  const g = strikeGrid(159.65);
  assert.equal(g.length, 9);
  assert.equal(g[4], 160);
  assert.equal(g[1] - g[0], 2.5);
  assert.equal(strikeGrid(522.4)[1] - strikeGrid(522.4)[0], 10);
});

test('premiums round to 0.0001 USDC: asks up, bids down', () => {
  assert.equal(premiumRaw(2.7891, 0.05, 'ask'), 139_500n); // 0.139455 → 0.1395
  assert.equal(premiumRaw(2.7891, 0.05, 'bid'), 139_400n);
  assert.equal(premiumRaw(1.4, 0.05, 'ask'), 70_000n); // exact stays exact
});
