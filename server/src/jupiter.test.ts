import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLimiter, readLendUsdc, readLendPosition, lendBody, fetchJupiterPrices } from './jupiter.ts';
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

/* ---------------- prices: chain mint <-> mainnet mint ---------------- */
// Jupiter knows only mainnet mints. On devnet the desk's mints are mocks, so the request carries the mainnet mint
// and the answer is keyed back by the chain mint; the raw body (hashed on chain for the roll) stays Jupiter's.
const MAIN_NVDA = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const MAIN_AAPL = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
const CHAIN_NVDA = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi5';
const CHAIN_AAPL = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';

async function withFetch<T>(body: string, status: number, f: (asked: () => string) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  let url = '';
  globalThis.fetch = (async (u: any) => {
    url = String(u);
    return new Response(body, { status });
  }) as typeof fetch;
  try {
    return await f(() => url);
  } finally {
    globalThis.fetch = real;
  }
}

test('fetchJupiterPrices asks for the mainnet mint and answers under the chain mint', async () => {
  const toMainnet = (m: string) => ({ [CHAIN_NVDA]: MAIN_NVDA, [CHAIN_AAPL]: MAIN_AAPL } as Record<string, string>)[m] ?? m;
  const raw = JSON.stringify({ [MAIN_NVDA]: { usdPrice: 190.5, decimals: 8 }, [MAIN_AAPL]: { usdPrice: 280.25, decimals: 8 } });
  await withFetch(raw, 200, async (asked) => {
    const out = await fetchJupiterPrices([CHAIN_NVDA, CHAIN_AAPL], toMainnet);
    assert.ok(asked().endsWith(`?ids=${MAIN_NVDA},${MAIN_AAPL}`), asked());
    assert.deepEqual(Object.keys(out.data).sort(), [CHAIN_NVDA, CHAIN_AAPL].sort());
    assert.equal(out.data[CHAIN_NVDA].usdPrice, 190.5);
    assert.equal(out.data[CHAIN_AAPL].usdPrice, 280.25);
    assert.equal(out.raw, raw, 'raw is the untouched Jupiter body');
    assert.equal(out.url, asked(), 'url is what was requested');
  });
});

test('fetchJupiterPrices passes an unknown mint through and leaves a mint Jupiter did not price out', async () => {
  const toMainnet = (m: string) => (m === CHAIN_NVDA ? MAIN_NVDA : m);
  const OTHER = 'So11111111111111111111111111111111111111112';
  const raw = JSON.stringify({ [OTHER]: { usdPrice: 150 } }); // no price for the NVDA mock
  await withFetch(raw, 200, async (asked) => {
    const out = await fetchJupiterPrices([CHAIN_NVDA, OTHER], toMainnet);
    assert.ok(asked().endsWith(`?ids=${MAIN_NVDA},${OTHER}`), asked());
    assert.equal(out.data[OTHER].usdPrice, 150);
    assert.equal(out.data[CHAIN_NVDA], undefined, 'missing price stays missing, not invented');
    assert.equal(out.data[MAIN_NVDA], undefined, 'the mainnet mint is not leaked into a devnet answer');
  });
});

test('fetchJupiterPrices without a mapping behaves as before (identity)', async () => {
  const raw = JSON.stringify({ [MAIN_NVDA]: { usdPrice: 1 } });
  await withFetch(raw, 200, async (asked) => {
    const out = await fetchJupiterPrices([MAIN_NVDA]);
    assert.ok(asked().endsWith(`?ids=${MAIN_NVDA}`));
    assert.deepEqual(out.data, JSON.parse(raw));
  });
});

test('fetchJupiterPrices: HTTP errors and the 50-id limit are unchanged', async () => {
  await withFetch('nope', 503, async () => {
    await assert.rejects(fetchJupiterPrices([MAIN_NVDA]), /Jupiter price HTTP 503: nope/);
  });
  await assert.rejects(fetchJupiterPrices(Array.from({ length: 51 }, (_, i) => String(i))), /at most 50/);
});
