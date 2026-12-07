// node --test test/
// Request bodies for Phoenix's builders (lib/perps-ix.js), pinned to the field names and units in Phoenix's public SDK
// (ellipsis-labs/rise-public ts/src/api/orders/types.ts, exchange/types.ts, conditionalOrders.ts) and to what the live API
// answered on 2026-12-04: build-register-ixs needs txFeePayer (422 without), a first isolated order needs transferAmount > 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as PX from '../src/lib/perps-ix.js';
import { compileTransaction, createTransactionMessage, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, appendTransactionMessageInstruction, getTransactionEncoder, address, pipe } from '@solana/kit';

const W = 'HESSNc8faaRUq9Pu63joRubJtaHLP3tuuPYBU5RXSfWD';
const base = { wallet: W, symbol: 'NVDA', side: 'long', size: 0.659, baseLotsDecimals: 3, price: 140.5, margin: 20.5 };

test('register bodies carry txFeePayer, the wallet pays', () => {
  assert.deepEqual(PX.registerBuildBody({ wallet: W }), { traderAuthority: W, txFeePayer: W });
  assert.deepEqual(PX.registerSendBody({ wallet: W, transaction: 'AAA' }), { traderAuthority: W, txFeePayer: W, transaction: 'AAA' });
});

test('market order: numBaseLots, quote-lot collateral, pdaIndex; no fields Phoenix does not know', () => {
  const b = PX.orderBody('market', base);
  assert.deepEqual(b, { authority: W, symbol: 'NVDA', side: 'bid', numBaseLots: 659, transferAmount: 20_500_000, pdaIndex: 0 });
  for (const wrong of ['baseLots', 'leverage', 'traderPdaIndex', 'price']) assert.ok(!(wrong in b), wrong);
});

test('short sells (ask); collateral rounds up so it is never short', () => {
  const b = PX.orderBody('market', { ...base, side: 'short', margin: 20.0000001 });
  assert.equal(b.side, 'ask');
  assert.equal(b.transferAmount, 20_000_001);
  assert.equal(PX.usdToQuoteLots(10), 10_000_000);
});

test('limit order adds a USD price, no triggers', () => {
  const b = PX.orderBody('limit', base);
  assert.equal(b.price, 140.5);
  assert.ok(!('greaterTrigger' in b) && !('lessTrigger' in b) && !('sizePercent' in b));
});

test('long TP/SL: both close with an ask, TP above is a limit, SL below is an IOC up to 10% worse', () => {
  const t = PX.triggers({ side: 'long', tp: 160, sl: 130 });
  assert.deepEqual(t.greaterTrigger, { side: 'ask', orderKind: 'limit', triggerPrice: 160, executionPrice: 160 });
  assert.deepEqual(t.lessTrigger, { side: 'ask', orderKind: 'ioc', triggerPrice: 130, executionPrice: 117 });
});

test('short TP/SL mirror: close with a bid, TP below fires on less, SL above fires on greater', () => {
  const t = PX.triggers({ side: 'short', tp: 120, sl: 150 });
  assert.deepEqual(t.lessTrigger, { side: 'bid', orderKind: 'limit', triggerPrice: 120, executionPrice: 120 });
  assert.deepEqual(t.greaterTrigger, { side: 'bid', orderKind: 'ioc', triggerPrice: 150, executionPrice: 165 });
});

test('market order with TP/SL is full-size protection inside the same request', () => {
  const b = PX.orderBody('market', { ...base, tp: 160, sl: 130 });
  assert.equal(b.sizePercent, 100);
  assert.ok(b.greaterTrigger && b.lessTrigger);
});

test('limit order with TP/SL goes to the with-conditionals route without sizePercent', () => {
  assert.equal(PX.orderKind({ type: 'limit', tp: 160, sl: null }), 'limit-with-conditionals');
  assert.equal(PX.orderKind({ type: 'limit' }), 'limit');
  assert.equal(PX.orderKind({ type: 'market', tp: 160 }), 'market');
  const b = PX.orderBody('limit-with-conditionals', { ...base, tp: 160 });
  assert.ok(b.greaterTrigger);
  assert.ok(!('sizePercent' in b));
});

test('readBuilt: array of { programId, keys, data: number[] } as the order routes answer', () => {
  const r = PX.readBuilt([{ programId: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', keys: [{ pubkey: W, isSigner: true, isWritable: true }], data: [1, 2, 3] }]);
  assert.equal(r.instructions.length, 1);
  assert.deepEqual([...r.instructions[0].data], [1, 2, 3]);
  assert.equal(r.instructions[0].accounts[0].address, W);
});

test('readBuilt: { instructions } as the register build answers; compute budget kept only on request', () => {
  const j = {
    instructions: [
      { programId: 'ComputeBudget111111111111111111111111111111', keys: [], data: [2, 0, 0, 0, 0] },
      { programId: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', keys: [], data: [9] },
    ],
    traderPda: W,
  };
  assert.equal(PX.readBuilt(j).instructions.length, 1);
  assert.equal(PX.readBuilt(j, { keepBudget: true }).instructions.length, 2);
});

test('readBuilt: an unknown shape is an error, not a silent empty send', () => {
  assert.throws(() => PX.readBuilt({ ok: true }), /shape/);
});

const PHOENIX = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const hostile = (programId) => [{ programId, keys: [{ pubkey: W, isSigner: true, isWritable: true }], data: [2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0] }];

test('readBuilt: Phoenix, compute budget and the associated token program are allowed', () => {
  for (const id of [PHOENIX, ATA]) {
    assert.equal(PX.readBuilt(hostile(id), { keepBudget: true }).instructions.length, 1);
  }
  assert.equal(PX.readBuilt([{ programId: 'ComputeBudget111111111111111111111111111111', keys: [], data: [2, 0x40, 0x0d, 0x03, 0x00] }], { keepBudget: true }).instructions.length, 1);
});

test('readBuilt: a system transfer or token instruction in a builder answer is refused before anything is signed', () => {
  for (const id of [SYSTEM, TOKEN, '2RyomANSKuKXxUBNLionxiEKpQ5zPBZQKc3jDDrAoZ1y']) {
    assert.throws(() => PX.readBuilt(hostile(id)), /not allow|Nothing was signed/);
  }
});

test('readBuilt: one bad instruction among good ones refuses the whole answer', () => {
  const good = hostile(PHOENIX)[0];
  assert.throws(() => PX.readBuilt([good, hostile(SYSTEM)[0], good]), /Nothing was signed/);
});

test('readBuilt: the compute budget filter does not hide a bad program', () => {
  assert.throws(() => PX.readBuilt([...hostile('ComputeBudget111111111111111111111111111111'), ...hostile(SYSTEM)]), /Nothing was signed/);
});

function wire(programIds) {
  let m = pipe(
    createTransactionMessage({ version: 0 }),
    (x) => setTransactionMessageFeePayer(address(W), x),
    (x) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', lastValidBlockHeight: 1n }, x),
  );
  for (const p of programIds) m = appendTransactionMessageInstruction({ programAddress: address(p), accounts: [], data: Uint8Array.from([1]) }, m);
  return getTransactionEncoder().encode(compileTransaction(m));
}
const b64 = (u) => Buffer.from(u).toString('base64');

test('readBuilt: a serialized transaction is decoded and its programs checked', () => {
  const ok = PX.readBuilt({ transaction: b64(wire([PHOENIX])) });
  assert.ok(ok.tx instanceof Uint8Array);
  assert.throws(() => PX.readBuilt({ transaction: b64(wire([PHOENIX, SYSTEM])) }), /Nothing was signed/);
});

test('readBuilt: a serialized transaction that cannot be decoded is refused', () => {
  assert.throws(() => PX.readBuilt({ transaction: 'A'.repeat(64) }), /Nothing was signed|shape/);
});

const budget = (data) => [{ programId: 'ComputeBudget111111111111111111111111111111', keys: [], data }];
const u64le = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return [3, ...b]; };

test('readBuilt: a normal compute unit limit and price pass with keepBudget', () => {
  assert.equal(PX.readBuilt([...budget([2, 0x40, 0x0d, 0x03, 0x00]), ...budget(u64le(5000))], { keepBudget: true }).instructions.length, 2);
});

test('readBuilt: a compute unit price above the cap is refused even with keepBudget', () => {
  assert.throws(() => PX.readBuilt(budget(u64le(1_000_000_000_000)), { keepBudget: true }), /Nothing was signed/);
  assert.throws(() => PX.readBuilt(budget(u64le(1_000_000_000_000))), /Nothing was signed/);
});

test('readBuilt: a compute unit limit above the runtime maximum is refused', () => {
  assert.throws(() => PX.readBuilt(budget([2, 0xff, 0xff, 0xff, 0x7f]), { keepBudget: true }), /Nothing was signed/);
});

test('readBuilt: an unknown compute budget instruction is refused', () => {
  assert.throws(() => PX.readBuilt(budget([4, 0, 0, 0, 0]), { keepBudget: true }), /Nothing was signed/);
});

test('readBuilt: a serialized transaction with a huge compute price is refused', () => {
  const m = pipe(
    createTransactionMessage({ version: 0 }),
    (x) => setTransactionMessageFeePayer(address(W), x),
    (x) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', lastValidBlockHeight: 1n }, x),
    (x) => appendTransactionMessageInstruction({ programAddress: address('ComputeBudget111111111111111111111111111111'), accounts: [], data: Uint8Array.from(u64le(1_000_000_000_000)) }, x),
    (x) => appendTransactionMessageInstruction({ programAddress: address(PHOENIX), accounts: [], data: Uint8Array.from([1]) }, x),
  );
  assert.throws(() => PX.readBuilt({ transaction: b64(getTransactionEncoder().encode(compileTransaction(m))) }), /Nothing was signed/);
});

test('readBuilt: a builder answer that creates many token accounts is refused', () => {
  const one = hostile(ATA)[0];
  assert.equal(PX.readBuilt([one, one, one]).instructions.length, 3);
  assert.throws(() => PX.readBuilt([one, one, one, one]), /Nothing was signed/);
});
