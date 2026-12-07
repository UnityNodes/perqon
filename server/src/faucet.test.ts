// Devnet faucet: instruction bytes, one-transaction fit, and the cooldown / per-IP cap / failure rules on an in-memory
// database. The send function is a fake: no network, no signing of real transactions.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Instruction } from '@solana/kit';
import { openDb } from './db.ts';
import { b58encode, parseSecretKey } from './keys.ts';
import { ATA_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, SYSTEM_PROGRAM, findAta } from './program.ts';
import {
  createFaucet, faucetTokens, buildFaucetGroups, fitBatches, estimateTxBytes, plainDuration,
  FAUCET_USDC, FAUCET_MARKET_TOKENS, FAUCET_COOLDOWN_S, FAUCET_IP_CAP,
} from './faucet.ts';

const key = (n: number) => b58encode(new Uint8Array(32).fill(n));
const USDC = key(1);
const MARKETS = [
  { symbol: 'NVDAx', mint: key(2) }, { symbol: 'AAPLx', mint: key(3) }, { symbol: 'TSLAx', mint: key(4) },
  { symbol: 'SPYx', mint: key(5) }, { symbol: 'QQQx', mint: key(6) },
];
const WALLET = key(40);
const PAYER = key(41);
const hex = (b: ArrayLike<number>) => Buffer.from(b as ArrayLike<number> as Uint8Array).toString('hex');
const u64le = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b.toString('hex'); };

test('the token list: USDC first (classic SPL, 6 dec, 5000), then each market (Token-2022, 8 dec, 2)', () => {
  const t = faucetTokens(USDC, MARKETS);
  assert.deepEqual(t.map((x) => x.symbol), ['USDC', 'NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx']);
  assert.deepEqual(t[0], { symbol: 'USDC', mint: USDC, tokenProgram: TOKEN_PROGRAM, decimals: 6, amount: 5_000_000_000n, whole: FAUCET_USDC });
  assert.equal(FAUCET_USDC, 5000);
  assert.equal(FAUCET_MARKET_TOKENS, 2);
  for (const x of t.slice(1)) {
    assert.equal(x.tokenProgram, TOKEN_2022_PROGRAM);
    assert.equal(x.decimals, 8);
    assert.equal(x.amount, 200_000_000n);
  }
});

test('instruction bytes: ATA CreateIdempotent (tag 1) then MintToChecked (tag 14), accounts and roles', async () => {
  const groups = await buildFaucetGroups(WALLET, PAYER, faucetTokens(USDC, MARKETS));
  assert.equal(groups.length, 6);
  for (const g of groups) assert.equal(g.length, 2);

  // USDC: classic token program
  const [create, mint] = groups[0];
  const usdcAta = await findAta(WALLET, USDC, TOKEN_PROGRAM);
  assert.equal(create.programAddress, ATA_PROGRAM);
  assert.equal(hex(create.data!), '01');
  assert.deepEqual(create.accounts!.map((a) => [a.address, a.role]), [
    [PAYER, 3], [usdcAta, 1], [WALLET, 0], [USDC, 0], [SYSTEM_PROGRAM, 0], [TOKEN_PROGRAM, 0],
  ]); // AccountRole: 3 writable signer, 1 writable, 0 readonly
  assert.equal(mint.programAddress, TOKEN_PROGRAM);
  assert.equal(hex(mint.data!), '0e' + u64le(5_000_000_000n) + '06');
  assert.deepEqual(mint.accounts!.map((a) => [a.address, a.role]), [[USDC, 1], [usdcAta, 1], [PAYER, 2]]); // 2 readonly signer

  // a market: Token-2022 for both instructions, 8 decimals, 2 tokens
  const nvdaAta = await findAta(WALLET, MARKETS[0].mint, TOKEN_2022_PROGRAM);
  const [c2, m2] = groups[1];
  assert.deepEqual(c2.accounts!.map((a) => a.address), [PAYER, nvdaAta, WALLET, MARKETS[0].mint, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM]);
  assert.equal(hex(m2.data!), '0e' + u64le(200_000_000n) + '08');
  assert.equal(m2.programAddress, TOKEN_2022_PROGRAM);
  assert.deepEqual(m2.accounts!.map((a) => a.address), [MARKETS[0].mint, nvdaAta, PAYER]);
});

test('all six tokens fit one transaction; a tight limit splits them in two, USDC first', async () => {
  const groups = await buildFaucetGroups(WALLET, PAYER, faucetTokens(USDC, MARKETS));
  const one = fitBatches(PAYER, groups);
  assert.equal(one.length, 1);
  assert.equal(one[0].length, 12);
  const size = estimateTxBytes(PAYER, one[0]);
  assert.ok(size > 300 && size <= 1232 - 64, `estimated ${size} bytes`);

  const limit = estimateTxBytes(PAYER, groups.slice(0, 3).flat()) + 1; // three tokens fit, a fourth does not
  const two = fitBatches(PAYER, groups, limit);
  assert.equal(two.length, 2);
  assert.equal(two[0].length, 6);
  assert.equal(two[1].length, 6);
  assert.equal(two[0][0].accounts![3].address, USDC, 'the first batch starts with USDC');
  assert.throws(() => fitBatches(PAYER, groups, 100), /does not fit/);
});

test('plainDuration reads as a sentence fragment', () => {
  assert.equal(plainDuration(30), '1 min');
  assert.equal(plainDuration(61), '2 min');
  assert.equal(plainDuration(3600), '1 h');
  assert.equal(plainDuration(3600 + 60), '1 h 1 min');
  assert.equal(plainDuration(86400 - 1), '24 h');
  assert.equal(plainDuration(23 * 3600 + 41 * 60), '23 h 41 min');
});

/* ---------------- claim rules ---------------- */
async function setup(over: { network?: 'devnet' | 'mainnet'; withKey?: boolean; sendImpl?: (b: Instruction[][]) => Promise<string[]> } = {}) {
  const db = openDb(':memory:');
  let t = 1_800_000_000;
  const sent: Instruction[][][] = [];
  const faucet = createFaucet({
    db, network: over.network ?? 'devnet', usdcMint: USDC, markets: MARKETS,
    key: over.withKey === false ? null : await parseSecretKey(b58encode(new Uint8Array(32).fill(7)), 'FAUCET_SECRET_KEY'),
    send: over.sendImpl ?? (async (b) => { sent.push(b); return b.map((_, i) => `sig${sent.length}.${i}`); }),
    now: () => t,
  });
  return { db, faucet, sent, tick: (s: number) => { t += s; }, now: () => t };
}

test('the faucet is off on mainnet and without a key, each with its own reason (503)', async () => {
  const a = await setup({ network: 'mainnet' });
  assert.equal(a.faucet.status().usable, false);
  await assert.rejects(a.faucet.claim(WALLET, '1.1.1.1'), (e: any) => e.status === 503 && /only exists on devnet/.test(e.message));
  const b = await setup({ withKey: false });
  assert.equal(b.faucet.status().usable, false);
  await assert.rejects(b.faucet.claim(WALLET, '1.1.1.1'), (e: any) => e.status === 503 && /FAUCET_SECRET_KEY/.test(e.message));
  assert.equal(a.sent.length + b.sent.length, 0);
});

test('a claim needs a real wallet address (400) and sends nothing otherwise', async () => {
  const s = await setup();
  for (const bad of [undefined, null, 5, '', 'hello', key(1).slice(1), `${WALLET}0`]) {
    await assert.rejects(s.faucet.claim(bad, '1.1.1.1'), (e: any) => e.status === 400 && /not a Solana address/.test(e.message), String(bad));
  }
  assert.equal(s.sent.length, 0);
});

test('a claim mints USDC and every market in one transaction and answers with what was minted and when to come back', async () => {
  const s = await setup();
  assert.equal(s.faucet.status().usable, true);
  const r = await s.faucet.claim(WALLET, '1.1.1.1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    ok: true, signature: 'sig1.0', signatures: ['sig1.0'],
    minted: { USDC: 5000, NVDAx: 2, AAPLx: 2, TSLAx: 2, SPYx: 2, QQQx: 2 }, nextAt: s.now() + FAUCET_COOLDOWN_S,
  });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].length, 1, 'one transaction');
  assert.equal(s.sent[0][0].length, 12, 'six ATAs and six mints');
  const row = s.db.prepare('SELECT wallet, ip, ts, signatures FROM faucet_claims').get() as any;
  assert.deepEqual({ ...row }, { wallet: WALLET, ip: '1.1.1.1', ts: s.now(), signatures: 'sig1.0' });
});

test('the same wallet waits 24 h, with the time left in plain words (429), then may claim again', async () => {
  const s = await setup();
  await s.faucet.claim(WALLET, '1.1.1.1');
  const t0 = s.now();
  s.tick(3600);
  const no = await s.faucet.claim(WALLET, '2.2.2.2'); // a different address does not help
  assert.equal(no.status, 429);
  assert.equal(no.body.error, 'This wallet already got test tokens. You can ask again in 23 h.');
  assert.equal(no.body.nextAt, t0 + FAUCET_COOLDOWN_S);
  s.tick(FAUCET_COOLDOWN_S - 3600 - 90);
  const soon = await s.faucet.claim(WALLET, '2.2.2.2');
  assert.equal(soon.status, 429);
  assert.match(soon.body.error, /in 2 min\.$/);
  s.tick(90);
  assert.equal((await s.faucet.claim(WALLET, '2.2.2.2')).status, 200);
  assert.equal(s.sent.length, 2);
});

test('the cooldown survives a restart: it lives in the database, not in memory', async () => {
  const s = await setup();
  await s.faucet.claim(WALLET, '1.1.1.1');
  const again = createFaucet({
    db: s.db, network: 'devnet', usdcMint: USDC, markets: MARKETS, key: await parseSecretKey(b58encode(new Uint8Array(32).fill(7)), 'k'),
    send: async () => { throw new Error('must not send'); }, now: s.now,
  });
  assert.equal((await again.claim(WALLET, '1.1.1.1')).status, 429);
});

test('one address gets at most 5 claims per 24 h; the sixth wallet is told when the oldest claim ages out (429)', async () => {
  const s = await setup();
  assert.equal(FAUCET_IP_CAP, 5);
  const first = s.now();
  for (let i = 0; i < FAUCET_IP_CAP; i++) {
    assert.equal((await s.faucet.claim(key(50 + i), '9.9.9.9')).status, 200, `claim ${i}`);
    s.tick(60);
  }
  const no = await s.faucet.claim(key(99), '9.9.9.9');
  assert.equal(no.status, 429);
  assert.match(no.body.error, /^Too many wallets have claimed from this network address today\. Try again in 23 h 55 min\.$/);
  assert.equal(no.body.nextAt, first + FAUCET_COOLDOWN_S);
  assert.equal((await s.faucet.claim(key(99), '8.8.8.8')).status, 200, 'another address is unaffected');
  s.tick(FAUCET_COOLDOWN_S - 5 * 60 + 1); // the oldest claim is now past 24 h
  assert.equal((await s.faucet.claim(key(98), '9.9.9.9')).status, 200);
});

test('a failed send does not use up the wallet\'s turn or the address cap (502), and leaves no row', async () => {
  let fail = true;
  const s = await setup({ sendImpl: async (b) => { if (fail) throw new Error('simulation failed: insufficient funds for rent'); return b.map(() => 'ok'); } });
  const err = await s.faucet.claim(WALLET, '1.1.1.1').catch((e) => e);
  assert.equal(err.status, 502);
  assert.match(err.message, /could not send the tokens.*insufficient funds for rent.*try again/s);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM faucet_claims').get() as any).n, 0);
  fail = false;
  assert.equal((await s.faucet.claim(WALLET, '1.1.1.1')).status, 200);
});

test('two claims for one wallet at the same moment: the second is refused while the first is still sending', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const s = await setup({ sendImpl: async (b) => { await gate; return b.map(() => 'sig'); } });
  const a = s.faucet.claim(WALLET, '1.1.1.1');
  const b = await s.faucet.claim(WALLET, '1.1.1.1');
  assert.equal(b.status, 429);
  release();
  assert.equal((await a).status, 200);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM faucet_claims').get() as any).n, 1);
});

test('when the six tokens do not fit one transaction the faucet sends two, in order', async () => {
  const db = openDb(':memory:');
  const batches: Instruction[][][] = [];
  const faucet = createFaucet({
    db, network: 'devnet', usdcMint: USDC, markets: MARKETS, key: await parseSecretKey(b58encode(new Uint8Array(32).fill(7)), 'k'),
    maxTxBytes: 700, send: async (b) => { batches.push(b); return b.map((_, i) => `s${i}`); }, now: () => 1_800_000_000,
  });
  const r = await faucet.claim(WALLET, '1.1.1.1');
  assert.equal(r.status, 200);
  assert.equal(batches[0].length, 2);
  assert.deepEqual(r.body.signatures, ['s0', 's1']);
  assert.equal(r.body.signature, 's0');
  assert.equal(batches[0].flat().length, 12);
});
