// POST /api/faucet through the real HTTP layer on a devnet desk with a fake sender: status codes, bodies, the
// per-address cap and the config flag. (api.ts keeps its route table at module level, so this needs its own process.)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { b58encode, parseSecretKey } from './keys.ts';

// config.ts reads CLIENT_IP_HEADER at import, so the modules that depend on it are imported after it is set.
process.env.CLIENT_IP_HEADER = 'x-test-ip';
const { openDb } = await import('./db.ts');
const { initQuotes } = await import('./quotes.ts');
const { startApi } = await import('./api.ts');
const { createFaucet, FAUCET_IP_CAP } = await import('./faucet.ts');

const k = (n: number) => b58encode(new Uint8Array(32).fill(n));
const db = openDb(':memory:');
initQuotes(db, null);
let sends = 0;
const faucet = createFaucet({
  db, network: 'devnet', usdcMint: k(1), markets: [{ symbol: 'NVDAx', mint: k(2) }, { symbol: 'AAPLx', mint: k(3) }],
  key: await parseSecretKey(k(7), 'FAUCET_SECRET_KEY'),
  send: async (b) => { sends += b.length; return b.map((_, i) => `devsig${sends}-${i}`); },
});
const server = startApi({ db, startedAt: Math.floor(Date.now() / 1000), faucet }, 0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const call = async (p: string, body?: unknown, ip = '10.0.0.1') => {
  const r = await fetch(base + p, body === undefined ? { headers: { 'x-test-ip': ip } } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-ip': ip }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};

test('config and health tell the site the faucet is usable', async () => {
  assert.equal((await call('/api/config')).body.faucet, true);
  const h = (await call('/api/health')).body;
  assert.deepEqual(h.faucet, { usable: true, reason: null });
});

test('POST /api/faucet: 200 with signature(s), minted and nextAt; the same wallet again is 429 with the time left', async () => {
  const w = k(60);
  const ok = await call('/api/faucet', { wallet: w });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.signature, 'devsig1-0');
  assert.deepEqual(ok.body.signatures, ['devsig1-0']);
  assert.deepEqual(ok.body.minted, { USDC: 5000, NVDAx: 2, AAPLx: 2 });
  assert.ok(ok.body.nextAt > Date.now() / 1000 + 86000);
  const again = await call('/api/faucet', { wallet: w });
  assert.equal(again.status, 429);
  assert.match(again.body.error, /^This wallet already got test tokens\. You can ask again in 2[34] h/);
  assert.equal(typeof again.body.nextAt, 'number');
});

test('POST /api/faucet: a bad wallet is 400, a missing body is 400, and nothing is sent', async () => {
  const before = sends;
  assert.equal((await call('/api/faucet', { wallet: 'nope' })).status, 400);
  assert.equal((await call('/api/faucet', {})).status, 400);
  assert.equal(sends, before);
});

test('POST /api/faucet: the per-address cap counts the client address (CLIENT_IP_HEADER), not the socket', async () => {
  // the first test already used one claim from 10.0.0.1
  for (let i = 0; i < FAUCET_IP_CAP - 1; i++) assert.equal((await call('/api/faucet', { wallet: k(70 + i) })).status, 200, `claim ${i}`);
  const no = await call('/api/faucet', { wallet: k(99) });
  assert.equal(no.status, 429);
  assert.match(no.body.error, /Too many wallets have claimed from this network address/);
  assert.equal((await call('/api/faucet', { wallet: k(99) }, '10.0.0.2')).status, 200, 'another client address is unaffected');
});

test('GET on the faucet route is 405, not a mint', async () => {
  assert.equal((await call('/api/faucet')).status, 405);
});
