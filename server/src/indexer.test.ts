// Indexer, leaderboard SQL, referrals and Flight attribution on an in-memory SQLite fixture. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ed from '@noble/ed25519';
import { openDb, getMeta, setMeta } from './db.ts';
import {
  applyTxEvents, recomputePosition, leaderboard, weekRange, LEADERBOARD_SQL, PRIZE_SCALE, referralCode, referralMessage, bindReferral,
  verifyFlightTx, isClosingFill, notePerpTx, nextPayoutTs, referralView, referralTerms, Indexer, BACKFILL_TX_TRIES, indexerHealth,
} from './indexer.ts';
import { b58encode } from './keys.ts';
import { f64ToBits, type VitaEvent } from './program.ts';

const pk = (n: number) => b58encode(new Uint8Array(32).fill(n));
const FLIGHT = 'F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W';

/* ---------------- weeks ---------------- */
test('weekRange: ET Monday to Sunday, ISO week label', () => {
  const now = Date.UTC(2026, 11, 3, 18); // Thu 3 Dec 2026
  const w = weekRange('current', now);
  assert.equal(w.iso, '2026-W49');
  assert.equal(w.start, Date.UTC(2026, 10, 30, 5) / 1000); // Mon 30 Nov 00:00 EST
  assert.equal(w.end, Date.UTC(2026, 11, 7, 5) / 1000 - 1);
  assert.deepEqual(weekRange('2026-W49', now), w);
  assert.equal(weekRange('last', now).iso, '2026-W48');
  // the week DST ends (Sun 1 Nov 2026): starts at 00:00 EDT, ends at 00:00 EST
  const d = weekRange('2026-W44', now);
  assert.equal(d.start, Date.UTC(2026, 9, 26, 4) / 1000);
  assert.equal(d.end, Date.UTC(2026, 10, 2, 5) / 1000 - 1);
  // Sunday evening ET still belongs to the week that started on Monday
  assert.equal(weekRange('current', Date.UTC(2026, 11, 7, 3)).iso, '2026-W49');
  assert.throws(() => weekRange('2026-49', now), /week must be/);
});

test('nextPayoutTs: Monday 12:00 ET', () => {
  assert.equal(nextPayoutTs(Date.UTC(2026, 11, 3, 18)), Date.UTC(2026, 11, 7, 17) / 1000);
  assert.equal(nextPayoutTs(Date.UTC(2026, 11, 7, 17, 0, 1)), Date.UTC(2026, 11, 14, 17) / 1000);
});

/* ---------------- leaderboard SQL ---------------- */
function seedFills(db: ReturnType<typeof openDb>, wallet: string, n: number, markets: string[], o: { notional?: number; pnl?: number; fee?: number; vita?: number; ts: number; closed?: number }) {
  const ins = db.prepare(`INSERT INTO perp_fills (signature, fill_id, wallet, market, ts, notional, realized_pnl, phoenix_fee, vita_fee, closed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < n; i++) ins.run(`${wallet}-${o.ts}-${i}`, String(i), wallet, markets[i % markets.length], o.ts + i, o.notional ?? 100, o.pnl ?? 0, o.fee ?? 0, o.vita ?? 0, o.closed ?? 1);
}

test('leaderboard: qualification (10 closed trades, 3 markets, notional ≥ 25), ranking by return, prize pool 20% of Vita fees', () => {
  const db = openDb(':memory:');
  const now = Date.UTC(2026, 11, 3, 18);
  const w = weekRange('current', now);
  const t = w.start + 3600;
  const [A, B, C, D, E, F] = [1, 2, 3, 4, 5, 6].map(pk);
  seedFills(db, A, 10, ['NVDA', 'TSLA', 'AAPL'], { ts: t, pnl: 2, fee: 0.05, vita: 0.05 }); // ret (2-0.1)/100 = 1.9%
  seedFills(db, E, 12, ['NVDA', 'TSLA', 'SPY', 'QQQ'], { ts: t, pnl: 5, fee: 0.05, vita: 0.05 }); // 4.9%
  seedFills(db, B, 9, ['NVDA', 'TSLA', 'AAPL'], { ts: t, pnl: 50 }); // 9 trades: out
  seedFills(db, C, 10, ['NVDA', 'TSLA'], { ts: t, pnl: 50 }); // 2 markets: out
  seedFills(db, D, 10, ['NVDA', 'TSLA', 'AAPL'], { ts: t, notional: 20, pnl: 50 }); // below 25 USDC: out
  seedFills(db, F, 10, ['NVDA', 'TSLA', 'AAPL'], { ts: w.start - 86400, pnl: 50, vita: 1 }); // last week: out
  seedFills(db, F, 10, ['NVDA', 'TSLA', 'AAPL'], { ts: t, pnl: 50, closed: 0 }); // opening fills: out

  const rows = db.prepare(LEADERBOARD_SQL).all({ week_start: w.start, week_end: w.end }) as any[];
  assert.deepEqual(rows.map((r) => r.wallet), [E, A]);
  assert.ok(Math.abs(rows[0].ret - 0.049) < 1e-12);
  assert.ok(Math.abs(rows[1].ret - 0.019) < 1e-12);
  assert.equal(rows[0].trades, 12);
  assert.equal(rows[0].markets, 4);
  assert.equal(rows[0].volume, 1200);

  const lb = leaderboard(db, 'current', D, now);
  const weekFees = (10 + 12) * 0.05; // only fills inside the week; B, C, D, F have vita 0 here
  assert.ok(Math.abs(lb.prizePool - weekFees * 0.2) < 1e-12);
  assert.equal(lb.rows[0].rank, 1);
  assert.ok(Math.abs(lb.rows[0].prizeEst - lb.prizePool * PRIZE_SCALE[0]) < 1e-12);
  assert.deepEqual({ ranked: lb.you.ranked, trades: lb.you.trades, markets: lb.you.markets }, { ranked: false, trades: 0, markets: 0 }, 'fills under 25 USDC do not count');
  assert.equal(Math.abs(PRIZE_SCALE.reduce((a, x) => a + x, 0) - 1) < 1e-12, true);
});

/* ---------------- program events into positions ---------------- */
const P = pk(10), U = pk(11), MINT = pk(12);
const fill: VitaEvent = {
  tag: 1, name: 'Fill', position: P, user: U, mint: MINT, action: 2, strikePerToken: 165_465_330n, sizeRaw: 5_000_000n, expiryTs: 1796324400n,
  premium: 139_500n, fee: 0n, epoch: 3, multBits: f64ToBits(1.0017), ts: 1796300000n,
};
const exercise: VitaEvent = { tag: 3, name: 'Exercise', position: P, signer: U, ts: 1796325000n };
const settle: VitaEvent = { tag: 4, name: 'Settle', position: P, tokenAmount: 5_000_000n, usdcAmount: 8_273_266n, ts: 1796325100n };

test('events: idempotent, order-independent position state', () => {
  const db = openDb(':memory:');
  // settle seen first (backfill out of order), then fill, then exercise
  assert.equal(applyTxEvents(db, 'sig-settle', 300, 1796325100, [settle]), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM positions').get()!.n, 0, 'no row before the Fill is known');
  assert.equal(applyTxEvents(db, 'sig-fill', 100, 1796300000, [fill]), 1);
  let row = db.prepare('SELECT * FROM positions WHERE position = ?').get(P) as any;
  assert.equal(row.state, 'Settled');
  assert.equal(applyTxEvents(db, 'sig-ex', 200, 1796325000, [exercise]), 1);
  assert.equal(applyTxEvents(db, 'sig-ex', 200, 1796325000, [exercise]), 0, 'same tx twice adds nothing');
  row = db.prepare('SELECT * FROM positions WHERE position = ?').get(P) as any;
  assert.equal(row.state, 'Settled');
  assert.equal(row.user, U);
  assert.equal(row.is_call, 1);
  assert.equal(row.pool_is_writer, 1, 'UserBuysCall: the pool writes');
  assert.equal(row.strike_per_token, 165_465_330);
  assert.equal(row.exercise_sig, 'sig-ex');
  assert.equal(row.settle_sig, 'sig-settle');
  assert.equal(row.settle_usdc, 8_273_266);
  assert.ok(Math.abs(row.mult - 1.0017) < 1e-15);
  const ev = db.prepare("SELECT wallet FROM events WHERE name = 'Fill'").get() as any;
  assert.equal(ev.wallet, U);
  recomputePosition(db, P); // re-running changes nothing
  assert.equal((db.prepare('SELECT state FROM positions WHERE position = ?').get(P) as any).state, 'Settled');
});

test('events: only Fill → Open; Close wins over everything', () => {
  const db = openDb(':memory:');
  applyTxEvents(db, 'f', 1, null, [fill]);
  assert.equal((db.prepare('SELECT state FROM positions').get() as any).state, 'Open');
  applyTxEvents(db, 'c', 2, null, [{ tag: 2, name: 'Close', position: P, user: U, premium: 120_000n, fee: 6_000n, ts: 1796310000n }]);
  const r = db.prepare('SELECT state, close_premium FROM positions').get() as any;
  assert.equal(r.state, 'Closed');
  assert.equal(r.close_premium, 120_000);
});

test('events: Roll writes the epochs row', () => {
  const db = openDb(':memory:');
  applyTxEvents(db, 'roll', 5, 1796349000, [{
    tag: 11, name: 'Roll', epoch: 3, navStart: 1_000_000_000n, navEnd: 1_010_000_000n, result: 10_000_000n, juniorEnd: 210_000_000n, seniorEnd: 800_000_000n,
    sharePriceE12: 1_000_000_000_000n, nextEndTs: 1796954400n, pricesHash: new Uint8Array(32).fill(0xab), ts: 1796349000n,
  }]);
  const e = db.prepare('SELECT * FROM epochs WHERE epoch = 3').get() as any;
  assert.equal(e.nav_end, 1_010_000_000);
  assert.equal(e.prices_hash, 'ab'.repeat(32));
  assert.equal(e.signature, 'roll');
});

/* ---------------- referrals ---------------- */
test('referrals: code, signed bind, self/duplicate/after-trade refused', async () => {
  const db = openDb(':memory:');
  const seedRef = new Uint8Array(32).fill(21), seedInv = new Uint8Array(32).fill(22), seedLate = new Uint8Array(32).fill(23);
  const [refPub, invPub, latePub] = await Promise.all([seedRef, seedInv, seedLate].map((s) => ed.getPublicKeyAsync(s)));
  const referrer = b58encode(refPub), invitee = b58encode(invPub), late = b58encode(latePub);
  const code = referralCode(db, referrer);
  assert.match(code, /^[1-9A-HJ-NP-Za-km-z]{4}$/);
  assert.equal(referralCode(db, referrer), code, 'stable');

  const nonce = 'abcdef123456';
  const msg = new TextEncoder().encode(referralMessage(code, invitee, nonce));
  const sig = await ed.signAsync(msg, seedInv);
  const wrong = await ed.signAsync(msg, seedLate);
  await assert.rejects(bindReferral(db, { wallet: invitee, code, nonce, signature: b58encode(wrong) }), /does not match/);
  await assert.rejects(bindReferral(db, { wallet: invitee, code, nonce: 'other12345', signature: b58encode(sig) }), /does not match/);
  const ok = await bindReferral(db, { wallet: invitee, code, nonce, signature: Buffer.from(sig).toString('base64') });
  assert.deepEqual(ok, { ok: true, invitee, referrer, code });
  await assert.rejects(bindReferral(db, { wallet: invitee, code, nonce, signature: b58encode(sig) }), /already bound/);

  const selfSig = await ed.signAsync(new TextEncoder().encode(referralMessage(code, referrer, nonce)), seedRef);
  await assert.rejects(bindReferral(db, { wallet: referrer, code, nonce, signature: b58encode(selfSig) }), /yourself/);

  notePerpTx(db, late, b58encode(new Uint8Array(64).fill(5)));
  const lateSig = await ed.signAsync(new TextEncoder().encode(referralMessage(code, late, nonce)), seedLate);
  await assert.rejects(bindReferral(db, { wallet: late, code, nonce, signature: b58encode(lateSig) }), /first visit/);
  await assert.rejects(bindReferral(db, { wallet: invitee, code: 'zzzz', nonce, signature: b58encode(sig) }), /Unknown referral code/);
});

test('referralView: one row per invited wallet; reward needs the unlock volume and only counts fees inside the window', () => {
  const db = openDb(':memory:');
  const [R, A, B] = [41, 42, 43].map(pk);
  const t = 1_800_000_000;
  const bind = db.prepare('INSERT INTO referrals (invitee, referrer, code, message, sig, bound_at) VALUES (?, ?, ?, ?, ?, ?)');
  bind.run(A, R, 'abcd', 'm', 's', t);
  bind.run(B, R, 'abcd', 'm', 's', t + 10);
  seedFills(db, A, 2, ['NVDA'], { ts: t + 100, notional: 100, vita: 0.4 }); // 200 volume, 0.8 fees inside the window
  seedFills(db, A, 1, ['NVDA'], { ts: t + 91 * 86400, notional: 100, vita: 5 }); // volume counts, fee is past the 90 days

  let v = referralView(db, R);
  assert.deepEqual(v.friends.map((f) => f.wallet), [A, B]);
  assert.equal(v.friends[0].joinedAt, t);
  assert.equal(v.friends[0].volume, 300);
  assert.ok(Math.abs(v.friends[0].fees - 0.8) < 1e-9);
  assert.equal(v.friends[1].volume, 0);
  assert.equal(v.unlocked, false);
  assert.equal(v.earned, 0, 'locked until the referrer has traded the unlock volume');
  assert.equal(v.friends[0].reward, 0);

  seedFills(db, R, 6, ['NVDA'], { ts: t, notional: 100 }); // 600 own volume
  v = referralView(db, R);
  assert.equal(v.unlocked, true);
  assert.ok(Math.abs(v.friends[0].reward - 0.2) < 1e-9, '25% of 0.8');
  assert.ok(Math.abs(v.earned - 0.2) < 1e-9);
  assert.equal(v.inviteeVolume, 300);
  assert.deepEqual(referralTerms(), { share: 0.25, days: 90, unlockVolume: 500, payout: 'weekly' });
});

/* ---------------- Flight attribution ---------------- */
function flightTx(o: { builderInIx?: boolean; feeUnder?: string; err?: any; inner?: boolean } = {}) {
  const builder = pk(30);
  const keys = [pk(31), FLIGHT, builder, pk(32)];
  const ix = { programIdIndex: 1, accounts: o.builderInIx === false ? [0, 3] : [0, 2, 3], data: '' };
  const under = o.feeUnder ?? FLIGHT;
  return {
    builder,
    tx: {
      transaction: { message: { accountKeys: keys, instructions: o.inner ? [{ programIdIndex: 3, accounts: [0], data: '' }] : [ix] } },
      meta: {
        err: o.err ?? null,
        innerInstructions: o.inner ? [{ index: 0, instructions: [ix] }] : [],
        logMessages: [
          `Program ${under} invoke [1]`,
          'Program log: Found trade amount 1500000000, collected fee: 750000',
          `Program ${under} success`,
        ],
      },
    },
  };
}

test('verifyFlightTx: builder authority in a Flight instruction and the fee log under Flight', () => {
  const a = flightTx();
  assert.deepEqual(verifyFlightTx(a.tx, a.builder, FLIGHT), { ok: true, builderIx: true, fee: 0.75, amounts: [1500000000] });
  const inner = flightTx({ inner: true });
  assert.equal(verifyFlightTx(inner.tx, inner.builder, FLIGHT).ok, true, 'Flight as an inner instruction');
  const noBuilder = flightTx({ builderInIx: false });
  assert.equal(verifyFlightTx(noBuilder.tx, noBuilder.builder, FLIGHT).ok, false);
  const otherLog = flightTx({ feeUnder: pk(33) });
  const r = verifyFlightTx(otherLog.tx, otherLog.builder, FLIGHT);
  assert.equal(r.ok, false, 'fee line logged by another program does not count');
  assert.equal(r.builderIx, true);
  const failed = flightTx({ err: { InstructionError: [0, 'Custom'] } });
  assert.equal(verifyFlightTx(failed.tx, failed.builder, FLIGHT).ok, false);
  assert.equal(verifyFlightTx(a.tx, pk(40), FLIGHT).ok, false, 'another builder');
});

test('isClosingFill', () => {
  assert.equal(isClosingFill(0, 5), false);
  assert.equal(isClosingFill(5, 8), false);
  assert.equal(isClosingFill(5, 2), true);
  assert.equal(isClosingFill(5, 0), true);
  assert.equal(isClosingFill(-5, 3), true);
  assert.equal(isClosingFill(-5, -7), false);
});

test('notePerpTx validates wallet and signature', () => {
  const db = openDb(':memory:');
  assert.throws(() => notePerpTx(db, 'nope', b58encode(new Uint8Array(64))), /wallet/);
  assert.throws(() => notePerpTx(db, pk(1), 'abc'), /signature/);
  notePerpTx(db, pk(1), b58encode(new Uint8Array(64).fill(3)));
  notePerpTx(db, pk(1), b58encode(new Uint8Array(64).fill(3)));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM perp_tx').get() as any).n, 1);
});

/* ---------------- backfill ---------------- */
const sig = (n: number) => `sig${n}`;
const txOf = (i: number) => ({ slot: i, blockTime: 1_000 + i, meta: { logMessages: [], err: null } });
/** A node whose history is sig1..sigN: lists newest first and honours `until` the way getSignaturesForAddress does. */
const node = (n: number, o: { ghost?: number; log?: string[] } = {}) => ({
  getSignaturesForAddress: async (_a: string, p: { before?: string; until?: string; limit?: number }) => {
    const all = Array.from({ length: n }, (_, i) => n - i).map((i) => ({ signature: sig(i), slot: i, err: null, blockTime: 1_000 + i }));
    const stop = p.until ? all.findIndex((x) => x.signature === p.until) : -1;
    if (p.until && stop < 0) throw new Error(`getSignaturesForAddress: Transaction ${p.until} not found`);
    const upto = stop < 0 ? all : all.slice(0, stop);
    const from = p.before ? upto.findIndex((x) => x.signature === p.before) + 1 : 0;
    return upto.slice(from, from + (p.limit ?? 1000));
  },
  getTransaction: async (s: string) => (Number(s.slice(3)) === o.ghost ? null : txOf(Number(s.slice(3)))),
});

test('backfill: a cursor the node does not know is dropped and the history it has is read again', async () => {
  const db = openDb(':memory:');
  setMeta(db, 'last_sig', 'gone');
  const n = node(2);
  const asked: (string | undefined)[] = [];
  const ix = new Indexer(db, { ...n, getSignaturesForAddress: async (a, p) => { asked.push(p.until); return n.getSignaturesForAddress(a, p); } });
  await ix.backfill();
  assert.deepEqual(asked, ['gone', undefined]);
  assert.equal(getMeta(db, 'last_sig'), sig(2));
  assert.equal(indexerHealth.backfillError, '');
});

test('backfill: other node errors keep the cursor and show up in health', async () => {
  const db = openDb(':memory:');
  setMeta(db, 'last_sig', sig(1));
  const ix = new Indexer(db, {
    getSignaturesForAddress: async () => { throw new Error('429 too many requests'); },
    getTransaction: async () => null,
  });
  await ix.backfill();
  assert.equal(getMeta(db, 'last_sig'), sig(1));
  assert.match(indexerHealth.backfillError, /429/);
});

test('backfill: a listed transaction the node never returns holds the cursor just before it for a few rounds, then is given up on', async () => {
  const db = openDb(':memory:');
  const fetched: string[] = [];
  const n = node(3, { ghost: 3 });
  const ix = new Indexer(db, { ...n, getTransaction: async (s) => { fetched.push(s); return n.getTransaction(s); } });
  for (let round = 1; round < BACKFILL_TX_TRIES; round++) {
    await ix.backfill();
    assert.equal(getMeta(db, 'last_sig'), sig(2), `round ${round}: everything before the missing one is done, the missing one is asked again`);
    assert.match(indexerHealth.backfillError, /1 transaction/);
  }
  await ix.backfill();
  assert.equal(getMeta(db, 'last_sig'), sig(3));
  assert.equal(indexerHealth.backfillError, '');
  for (const ok of [1, 2]) assert.equal(fetched.filter((s) => s === sig(ok)).length, 1, `sig${ok} is fetched once`);
});

test('backfill: a gap longer than one round is worked off oldest first over several rounds, none of it skipped', async () => {
  const db = openDb(':memory:');
  const fetched: string[] = [];
  const n = node(5);
  const ix = new Indexer(db, { ...n, getTransaction: async (s) => { fetched.push(s); return n.getTransaction(s); } }, 2);
  await ix.backfill();
  assert.equal(getMeta(db, 'last_sig'), sig(2));
  assert.match(indexerHealth.backfillError, /catching up/);
  await ix.backfill();
  assert.equal(getMeta(db, 'last_sig'), sig(4));
  await ix.backfill();
  assert.equal(getMeta(db, 'last_sig'), sig(5));
  assert.equal(indexerHealth.backfillError, '');
  assert.deepEqual(fetched, [1, 2, 3, 4, 5].map(sig));
});
