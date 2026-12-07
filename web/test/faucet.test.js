// node --test test/
// The test-token faucet: the request the desk gets, what it answers, and what the person reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError, normFaucet } from '../src/lib/api.js';
import { mintedText, claimTestTokens, onBalances, faucetOn } from '../src/lib/faucet.js';

const WALLET = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const reply = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
  json: async () => body,
});
/** Replaces fetch for one test; returns the requests it saw. */
function mockFetch(handler) {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return handler(url, init);
  };
  return seen;
}
const OK = { ok: true, minted: { USDC: 5000, NVDAx: 2, AAPLx: 2, TSLAx: 2 }, nextAt: 1_765_000_000 };

test('api.faucet posts the wallet to /api/faucet and returns what was minted', async () => {
  const seen = mockFetch(() => reply(200, OK));
  const r = await api.faucet(WALLET);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/faucet');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].init.body), { wallet: WALLET });
  assert.deepEqual(r, { minted: { USDC: 5000, NVDAx: 2, AAPLx: 2, TSLAx: 2 }, nextAt: 1_765_000_000 });
});

test('api.faucet: a 429 and a 503 reject with the desk sentence, untouched', async () => {
  mockFetch(() => reply(429, { error: 'You can get more test tokens in 11 hours.' }));
  await assert.rejects(api.faucet(WALLET), (e) => e instanceof ApiError && e.status === 429 && e.message === 'You can get more test tokens in 11 hours.');
  mockFetch(() => reply(503, { error: 'The faucet is out of test USDC. Try again later.' }));
  await assert.rejects(api.faucet(WALLET), (e) => e instanceof ApiError && e.status === 503 && e.message === 'The faucet is out of test USDC. Try again later.');
});

test('api.faucet: no desk answering is reported as unreachable', async () => {
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(api.faucet(WALLET), (e) => e instanceof ApiError && e.unreachable === true);
});

test('normFaucet keeps numeric amounts only and treats ok:false as a refusal', () => {
  assert.deepEqual(normFaucet({ ok: true, minted: { USDC: '5000', NVDAx: 2, junk: 'x' } }), { minted: { USDC: 5000, NVDAx: 2 }, nextAt: null });
  assert.deepEqual(normFaucet({ ok: true }), { minted: {}, nextAt: null });
  assert.throws(() => normFaucet({ ok: false, error: 'Faucet is off.' }), (e) => e instanceof ApiError && e.message === 'Faucet is off.');
});

test('mintedText: USDC first, equal stock amounts grouped', () => {
  assert.equal(mintedText({ USDC: 5000, NVDAx: 2, AAPLx: 2, TSLAx: 2 }), 'Added 5,000 USDC and 2 each of NVDAx, AAPLx and TSLAx.');
  assert.equal(mintedText({ USDC: 5000, NVDAx: 2 }), 'Added 5,000 USDC and 2 NVDAx.');
  assert.equal(mintedText({ USDC: 100, NVDAx: 2, AAPLx: 1 }), 'Added 100 USDC, 2 NVDAx and 1 AAPLx.');
  assert.equal(mintedText({ NVDAx: 0 }), 'Test tokens added.');
  assert.equal(mintedText(undefined), 'Test tokens added.');
});

test('claimTestTokens: shows the result, brackets the request, and tells the pages to read balances again', async () => {
  mockFetch(() => reply(200, OK));
  const log = [];
  let reads = 0;
  const off = onBalances(() => reads++);
  const ok = await claimTestTokens(WALLET, { say: (t, err) => log.push(['say', t, err]), busy: (on) => log.push(['busy', on]) });
  off();
  assert.equal(ok, true);
  assert.deepEqual(log, [['busy', true], ['say', 'Added 5,000 USDC and 2 each of NVDAx, AAPLx and TSLAx.', false], ['busy', false]]);
  assert.equal(reads, 1);
});

test('claimTestTokens: a refusal shows the desk sentence as an error and reads nothing again', async () => {
  mockFetch(() => reply(429, { error: 'You can get more test tokens in 11 hours.' }));
  const log = [];
  let reads = 0;
  const off = onBalances(() => reads++);
  const ok = await claimTestTokens(WALLET, { say: (t, err) => log.push([t, err]) });
  off();
  assert.equal(ok, false);
  assert.deepEqual(log, [['You can get more test tokens in 11 hours.', true]]);
  assert.equal(reads, 0);
});

test('claimTestTokens: a second press while one request runs does nothing', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const seen = mockFetch(async () => {
    await gate;
    return reply(200, OK);
  });
  const first = claimTestTokens(WALLET, { say() {} });
  const second = await claimTestTokens(WALLET, { say() {} });
  assert.equal(second, false);
  release();
  assert.equal(await first, true);
  assert.equal(seen.length, 1);
});

test('faucetOn: false when the desk cannot be read, true only when /api/config says faucet: true', async () => {
  mockFetch(() => reply(500, { error: 'boom' }));
  assert.equal(await faucetOn(), false); // a failed read is not remembered
  mockFetch(() => reply(200, { quoteAuth: 'off', faucet: true }));
  assert.equal(await faucetOn(), true);
});
