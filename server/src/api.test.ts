// HTTP layer with no keys and no network reads: every route that needs chain/prices must answer with an explicit
// error or empty state, never invented numbers. Only routes that do not call out are exercised here.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import * as ed from '@noble/ed25519';
import { openDb } from './db.ts';
import { initQuotes } from './quotes.ts';
import { startApi } from './api.ts';
import { sessionMessage } from './session.ts';
import { PROGRAM_ID } from './config.ts';
import { b58encode, parseSecretKey } from './keys.ts';

delete process.env.JUPITER_API_KEY;
const db = openDb(':memory:');
initQuotes(db, null);
const server = startApi({ db, startedAt: Math.floor(Date.now() / 1000) }, 0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const get = async (p: string, init?: RequestInit) => {
  const r = await fetch(base + p, init);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
};
const post = (p: string, body: unknown) => get(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('health reports what is missing', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.programId, PROGRAM_ID);
  assert.equal(r.body.network, 'mainnet');
  assert.equal(r.body.faucet.usable, false);
  assert.equal(r.body.quoter.configured, false);
  assert.equal(r.body.chain.ok, false);
  assert.equal(r.body.spot.enabled, true);
  assert.equal(r.body.spot.keyed, false);
  assert.equal(r.body.keeper.enabled, false);
});

test('config: PDAs are derived locally', async () => {
  const r = await get('/api/config');
  assert.equal(r.status, 200);
  assert.match(r.body.programData, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(r.body.markets.length, 9);
  assert.equal(r.body.markets.filter((m: any) => m.options).length, 5);
  assert.equal(r.body.config, null, 'not read from chain yet: null, not a guess');
});

test('config: network, USDC mint and faucet flag (mainnet, no TOKENS_FILE: real USDC, no faucet)', async () => {
  const r = await get('/api/config');
  assert.equal(r.body.network, 'mainnet');
  assert.equal(r.body.usdcMint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(r.body.faucet, false);
});

test('faucet: on mainnet it answers 503 with the reason, never mints', async () => {
  const r = await post('/api/faucet', { wallet: b58encode(new Uint8Array(32).fill(9)) });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /only exists on devnet/);
});

test('no chain state: expiries empty with the reason, pool 503', async () => {
  const e = await get('/api/expiries');
  assert.deepEqual(e.body, { epoch: null, epochEnd: null, source: 'pool account not readable', expiries: [] });
  const p = await get('/api/pool');
  assert.equal(p.status, 503);
  assert.ok(p.body.error);
  const l = await get('/api/limits?market=NVDAx');
  assert.equal(l.status, 200);
  assert.equal(l.body.pool, null);
  assert.ok(l.body.status);
});

test('chain without a price answers 503, unknown market 400', async () => {
  assert.equal((await get('/api/chain?market=NVDAx')).status, 503);
  assert.equal((await get('/api/chain?market=METAx')).status, 400, 'no options on METAx');
  assert.equal((await get('/api/chain?market=XYZ')).status, 400);
});

test('quote: 503 without the quoter key, then sign-in required, then 503 while the pool is not readable', async () => {
  const seed = new Uint8Array(32).fill(42);
  const wallet = b58encode(await ed.getPublicKeyAsync(seed));
  const req = { wallet, market: 'NVDAx', action: 'buy_call', strike: 150, expiry: 1796324400, size: 0.05 };
  const noKey = await post('/api/quote', {});
  assert.equal(noKey.status, 503);
  assert.match(noKey.body.error, /QUOTER_SECRET_KEY is not set/);

  // a throwaway quoter key from a fixed seed: signs nothing that can reach a chain here
  initQuotes(db, await parseSecretKey(JSON.stringify(Array(32).fill(7)), 'TEST_QUOTER'));
  try {
    assert.equal((await post('/api/quote', req)).status, 401);
    const expires = Math.floor(Date.now() / 1000) + 3600;
    assert.equal((await post('/api/quote', { ...req, auth: { expires, signature: b58encode(new Uint8Array(64)) } })).status, 401);
    const signature = b58encode(await ed.signAsync(new TextEncoder().encode(sessionMessage(wallet, PROGRAM_ID, expires)), seed));
    const r = await post('/api/quote', { ...req, auth: { expires, signature } });
    assert.equal(r.status, 503);
    assert.ok(r.body.error);
    assert.equal((await get('/api/health')).body.quoter.configured, true);
  } finally {
    initQuotes(db, null);
  }
});

test('spot and cash check their input before calling Jupiter; Kamino is off with a reason', async () => {
  const s = await get('/api/spot/order?inputMint=x&outputMint=y&amount=1');
  assert.equal(s.status, 400);
  assert.match(s.body.error, /Spot pairs/);
  const w = await get('/api/cash/not-a-wallet');
  assert.equal(w.status, 400);
  assert.match(w.body.error, /Solana address/);
  const b = await post('/api/cash/mint', { signer: 'x', amount: '1' });
  assert.equal(b.status, 400);
  assert.match(b.body.error, /deposit, withdraw or redeem/);
  const k = await get('/api/facts/kamino');
  assert.equal(k.status, 503);
  assert.match(k.body.error, /NOT VERIFIED/);
});

test('leaderboard, referral, ack read the DB', async () => {
  const lb = await get('/api/leaderboard?week=current');
  assert.equal(lb.status, 200);
  assert.deepEqual(lb.body.rows, []);
  assert.equal(lb.body.prizePool, 0);
  const w = b58encode(new Uint8Array(32).fill(9));
  const ref = await get(`/api/referral/${w}`);
  assert.equal(ref.status, 200);
  assert.match(ref.body.code, /^[1-9A-HJ-NP-Za-km-z]{4}$/);
  assert.equal((await get(`/api/ack/${w}`)).body.acknowledged, false);
  assert.equal((await post('/api/ack', { wallet: w })).status, 200);
  assert.equal((await get(`/api/ack/${w}`)).body.acknowledged, true);
});

test('desk without chain state', async () => {
  const d = await get('/api/desk');
  assert.equal(d.status, 200);
  assert.equal(d.body.status.desk, 'unavailable');
  assert.equal(d.body.keys.quoter.server, null);
  assert.equal(d.body.limits, null);
});

test('input checks, 404/405, CORS, bad JSON', async () => {
  assert.equal((await get('/api/positions/notakey')).status, 400);
  assert.equal((await get('/api/epochs/abc/snapshot')).status, 400);
  assert.equal((await get('/api/nope')).status, 404);
  assert.equal((await get('/api/quote')).status, 405);
  const o = await fetch(base + '/api/quote', { method: 'OPTIONS' });
  assert.equal(o.status, 204);
  assert.equal(o.headers.get('access-control-allow-origin'), '*');
  const bad = await fetch(base + '/api/ack', { method: 'POST', body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal((await post('/api/perps/sent', { wallet: 'x', signature: 'y' })).status, 400);
});
