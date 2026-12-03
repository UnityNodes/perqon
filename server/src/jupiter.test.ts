import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLimiter, readLendUsdc, readLendPosition, lendBody } from './jupiter.ts';
import { USDC_MINT } from './config.ts';

// A fake clock: sleep() moves time forward instead of waiting.
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

test('limiter lets max calls through per window, then waits for the oldest to age out', async () => {
  const c = clock();
  const acquire = makeLimiter({ max: 2, windowMs: 10_000, maxWaitMs: 15_000, now: c.now, sleep: c.sleep });
  await acquire();
  await acquire();
  const before = c.now();
  await acquire();
  assert.equal(c.now() - before, 10_000);
});

test('limiter refuses with 429 instead of queueing past maxWaitMs', async () => {
  const c = clock();
  const acquire = makeLimiter({ max: 1, windowMs: 10_000, maxWaitMs: 5_000, now: c.now, sleep: c.sleep });
  await acquire();
  await assert.rejects(acquire(), (e: any) => e.status === 429);
});

// Shape copied from GET https://api.jup.ag/lend/v1/earn/tokens on 2026-12-03 (trimmed).
const TOKENS = [
  { id: 9, address: '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk', symbol: 'jlJupUSD', decimals: 6, assetAddress: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD', supplyRate: '923', rewardsRate: '25', totalRate: '948', convertToAssets: '1051003', liquiditySupplyData: { withdrawable: '1634182988183' } },
  { id: 2, address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', symbol: 'jlUSDC', decimals: 6, assetAddress: USDC_MINT, supplyRate: '346', rewardsRate: '25', totalRate: '371', convertToAssets: '1071987', liquiditySupplyData: { withdrawable: '87074055614247' } },
];

test('readLendUsdc picks the USDC market and reads rates in 1e4 units', () => {
  const u = readLendUsdc(TOKENS);
  assert.equal(u.jlMint, '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D');
  assert.equal(u.apy, 0.0371);
  assert.equal(u.supplyApy, 0.0346);
  assert.equal(u.rewardsApy, 0.0025);
  assert.equal(u.usdcPerShare, 1.071987);
  assert.equal(u.withdrawableUsdc, '87074055614247');
});

test('readLendUsdc fails loudly when the USDC market is missing', () => {
  assert.throws(() => readLendUsdc([TOKENS[0]]), /USDC/);
  assert.throws(() => readLendUsdc({} as any), /USDC/);
});

test('readLendPosition reads shares and USDC in the protocol, zero when there is none', () => {
  const p = readLendPosition([
    { token: { address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', assetAddress: USDC_MINT }, ownerAddress: 'W', shares: '932847', underlyingAssets: '1000000', underlyingBalance: '5.5', allowance: '0' },
  ]);
  assert.deepEqual(p, { shares: '932847', usdcRaw: '1000000' });
  assert.deepEqual(readLendPosition([]), { shares: '0', usdcRaw: '0' });
});

test('lendBody accepts deposit, withdraw by amount and redeem by shares, USDC only', () => {
  const W = 'ChwfHfe9FMEtxh5rTYLK76dv38Dji84Cmmfw95L9stra';
  assert.deepEqual(lendBody('deposit', { signer: W, amount: '1000000' }), { asset: USDC_MINT, signer: W, amount: '1000000' });
  assert.deepEqual(lendBody('withdraw', { signer: W, amount: '5' }), { asset: USDC_MINT, signer: W, amount: '5' });
  assert.deepEqual(lendBody('redeem', { signer: W, shares: '932847' }), { asset: USDC_MINT, signer: W, shares: '932847' });
  assert.throws(() => lendBody('mint', { signer: W, amount: '1' }), /deposit, withdraw or redeem/);
  assert.throws(() => lendBody('deposit', { signer: 'nope', amount: '1' }), /Solana address/);
  assert.throws(() => lendBody('deposit', { signer: W, amount: '0' }), /positive integer/);
  assert.throws(() => lendBody('deposit', { signer: W, amount: '1.5' }), /positive integer/);
  assert.throws(() => lendBody('redeem', { signer: W, amount: '1' }), /positive integer/);
});
