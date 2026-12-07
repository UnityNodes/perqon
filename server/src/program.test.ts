import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ed from '@noble/ed25519';
import { AccountRole } from '@solana/kit';
import {
  encodeQuote, decodeQuote, QUOTE_SIZE, ed25519IxData, ED25519_IX_SIZE, layoutOffsets, layoutSize,
  CONFIG_LAYOUT, MARKET_LAYOUT, POSITION_LAYOUT, POOL_LAYOUT, MEMBER_LAYOUT, EPOCH_LAYOUT,
  decodeConfig, decodeMarket, decodePosition, decodePool, decodeMember, decodeEpoch, decodeEvent, parseEvents, extractProgramData,
  positionAccounts, fillIx, exerciseIx, settleOrCollectIx, notePauseIx, initConfigIx, poolRollIx, findProgramData, findPosition,
  findConfig, findPool, findEpoch, f64ToBits, f64FromBits, feeOf, strikeUsdcOf, ZERO_PUBKEY, INSTRUCTIONS_SYSVAR, BPF_UPGRADEABLE_LOADER,
  type Quote,
} from './program.ts';
import { parseSecretKey, signBytes, verifyBytes, b58decode, b58encode } from './keys.ts';
import { PROGRAM_ID } from './config.ts';

const NVDAX = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WALLET = 'BJsbrDPdpxvzP35TYJ7gmrcumqxVSqwDeEb4Gg3aV4Ax';
const le64 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getBigUint64(o, true);
const le32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
const le16 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint16(o, true);
const pk = (b: Uint8Array, o: number) => b58encode(b.slice(o, o + 32));

function sampleQuote(): Quote {
  return {
    version: 1, program: PROGRAM_ID, mint: NVDAX, action: 2, strikePerToken: 165_465_330n, sizeRaw: 5_000_000n,
    expiryTs: 1796500800n, premium: 139_500n, wallet: WALLET, epoch: 7, validUntil: 1796251900n,
    quoteId: Uint8Array.from({ length: 16 }, (_, i) => i + 1), position: ZERO_PUBKEY,
  };
}

test('Quote is 190 bytes with every field at the INTERFACE.md offset', () => {
  const q = sampleQuote();
  const b = encodeQuote(q);
  assert.equal(b.length, 190);
  assert.equal(QUOTE_SIZE, 190);
  assert.equal(b[0], 1); // version @0
  assert.equal(pk(b, 1), PROGRAM_ID); // program @1
  assert.equal(pk(b, 33), NVDAX); // mint @33
  assert.equal(b[65], 2); // action @65
  assert.equal(le64(b, 66), 165_465_330n); // strike_per_token @66
  assert.equal(le64(b, 74), 5_000_000n); // size_raw @74
  assert.equal(le64(b, 82), 1796500800n); // expiry_ts @82
  assert.equal(le64(b, 90), 139_500n); // premium @90
  assert.equal(pk(b, 98), WALLET); // wallet @98
  assert.equal(le32(b, 130), 7); // epoch @130
  assert.equal(le64(b, 134), 1796251900n); // valid_until @134
  assert.deepEqual([...b.slice(142, 158)], Array.from({ length: 16 }, (_, i) => i + 1)); // quote_id @142
  assert.ok(b.slice(158, 190).every((x) => x === 0)); // position zeros @158
  const d = decodeQuote(b);
  assert.deepEqual({ ...d, quoteId: [...d.quoteId] }, { ...q, quoteId: [...q.quoteId] });
});

test('Close quote carries the position key at 158', () => {
  const q = { ...sampleQuote(), action: 4, position: NVDAX };
  assert.equal(pk(encodeQuote(q), 158), NVDAX);
});

test('Ed25519 instruction layout and the signature verifies with @noble over the 190 quote bytes', async () => {
  const key = await parseSecretKey(JSON.stringify(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff)), 'test');
  const msg = encodeQuote(sampleQuote());
  const sig = await signBytes(msg, key);
  assert.equal(sig.length, 64);
  assert.ok(await ed.verifyAsync(sig, msg, key.publicKey));
  assert.ok(await verifyBytes(sig, msg, key.publicKey));
  const bad = msg.slice();
  bad[90] ^= 1;
  assert.equal(await verifyBytes(sig, bad, key.publicKey), false);

  const d = ed25519IxData(key.publicKey, sig, msg);
  assert.equal(d.length, ED25519_IX_SIZE);
  assert.equal(d.length, 16 + 32 + 64 + 190);
  assert.equal(d[0], 1); // num_signatures
  assert.equal(d[1], 0); // padding
  assert.equal(le16(d, 2), 48); // signature_offset
  assert.equal(le16(d, 4), 0xffff);
  assert.equal(le16(d, 6), 16); // public_key_offset
  assert.equal(le16(d, 8), 0xffff);
  assert.equal(le16(d, 10), 112); // message_data_offset
  assert.equal(le16(d, 12), 190); // message_data_size
  assert.equal(le16(d, 14), 0xffff);
  assert.deepEqual(d.slice(16, 48), key.publicKey);
  assert.deepEqual(d.slice(48, 112), sig);
  assert.deepEqual(d.slice(112, 302), msg);
  // what the precompile does: read pubkey/sig/msg back from the offsets and verify
  assert.ok(await ed.verifyAsync(d.slice(le16(d, 2), le16(d, 2) + 64), d.slice(le16(d, 10), le16(d, 10) + le16(d, 12)), d.slice(le16(d, 6), le16(d, 6) + 32)));
});

test('secret key parsing: JSON array of 64, base58 of 64, rejects a mismatched public half', async () => {
  const seed = Array.from({ length: 32 }, (_, i) => i);
  const k32 = await parseSecretKey(JSON.stringify(seed), 'k');
  const k64 = await parseSecretKey(JSON.stringify([...k32.secret64]), 'k');
  assert.equal(k64.address, k32.address);
  const k58 = await parseSecretKey(b58encode(k32.secret64), 'k');
  assert.equal(k58.address, k32.address);
  const wrong = [...k32.secret64];
  wrong[40] ^= 1;
  await assert.rejects(parseSecretKey(JSON.stringify(wrong), 'k'));
  assert.equal(b58decode(ZERO_PUBKEY).length, 32);
});

/* ---- accounts: buffers written at the offsets in INTERFACE.md (hard-coded here, not taken from the layouts) ---- */
function buf(n: number) {
  const b = new Uint8Array(n);
  const dv = new DataView(b.buffer);
  return {
    b,
    u8: (o: number, v: number) => dv.setUint8(o, v),
    u16: (o: number, v: number) => dv.setUint16(o, v, true),
    u32: (o: number, v: number) => dv.setUint32(o, v, true),
    u64: (o: number, v: bigint) => dv.setBigUint64(o, v, true),
    i64: (o: number, v: bigint) => dv.setBigInt64(o, v, true),
    key: (o: number, s: string) => b.set(b58decode(s), o),
  };
}
const K = (i: number) => b58encode(Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j) & 0xff));

test('Config layout = 208 bytes at documented offsets', () => {
  const x = buf(208);
  x.u8(0, 1); x.u8(1, 254); x.u8(2, 1); x.u8(3, 5); x.u16(4, 500); x.u16(6, 6000); x.u16(8, 500); x.u16(10, 1000); x.u16(12, 5);
  x.key(16, K(1)); x.key(48, K(2)); x.key(80, K(3)); x.key(112, USDC);
  x.u64(144, 100_000_000n); x.u64(152, 1_000_000_000n); x.u64(160, 100_000_000n); x.u64(168, 200_000_000n);
  x.i64(176, 3600n); x.i64(184, 900n); x.i64(192, 900n); x.i64(200, 86400n);
  const c = decodeConfig(x.b);
  assert.equal(layoutSize(CONFIG_LAYOUT), 208);
  assert.deepEqual([c.tag, c.bump, c.deskPaused, c.marketCount, c.feeBps, c.lockedBps, c.premiumBudgetBps, c.strikeCapBps, c.seniorRatio], [1, 254, 1, 5, 500, 6000, 500, 1000, 5]);
  assert.deepEqual([c.admin, c.quoter, c.operator, c.usdcMint], [K(1), K(2), K(3), USDC]);
  assert.deepEqual([c.strikeCapMin, c.seniorCapTotal, c.seniorCapWallet, c.rebalanceCap], [100_000_000n, 1_000_000_000n, 100_000_000n, 200_000_000n]);
  assert.deepEqual([c.exerciseWindowS, c.minTenorS, c.closeCutoffS, c.pauseGraceS], [3600n, 900n, 900n, 86400n]);
  assert.throws(() => decodeConfig(x.b.slice(0, 207)));
  const wrongTag = x.b.slice(); wrongTag[0] = 2;
  assert.throws(() => decodeConfig(wrongTag));
});

test('Market layout = 112 bytes', () => {
  const x = buf(112);
  x.u8(0, 2); x.u8(1, 253); x.u8(2, 1); x.u8(3, 8); x.u8(4, 3); x.key(8, NVDAX); x.key(40, K(4));
  x.u64(72, 1_000_000n); x.u64(80, 10_000_000n); x.u64(88, 3_000_000n); x.u64(96, 7_000_000n); x.u64(104, 151_416_412n);
  const m = decodeMarket(x.b);
  assert.equal(layoutSize(MARKET_LAYOUT), 112);
  assert.deepEqual([m.enabled, m.decimals, m.index, m.mint, m.poolVault], [1, 8, 3, NVDAX, K(4)]);
  assert.deepEqual([m.minSizeRaw, m.maxSizeRaw, m.writtenCallsRaw, m.oiRaw, m.lastRollPrice], [1_000_000n, 10_000_000n, 3_000_000n, 7_000_000n, 151_416_412n]);
});

test('Position layout = 264 bytes; wallet memcmp offset 56', () => {
  const x = buf(264);
  x.u8(0, 3); x.u8(1, 252); x.u8(2, 1); x.u8(3, 0); x.u8(4, 0); x.u8(5, 1); x.u8(6, 1);
  x.b.set(Uint8Array.from({ length: 16 }, (_, i) => 100 + i), 8);
  x.key(24, NVDAX); x.key(56, WALLET); x.key(88, K(5)); x.key(120, K(6));
  x.u64(152, 140_000_000n); x.u64(160, 5_000_000n); x.u64(168, 7_000_000n); x.i64(176, 1796500800n); x.u64(184, 120_000n); x.u64(192, 6_000n);
  x.u64(200, 7_000_000n); x.u32(208, 9); x.i64(216, 1796000000n); x.i64(224, 1796500900n); x.i64(232, 1796500950n); x.i64(240, 1796501000n);
  x.i64(248, 1796600000n); x.u64(256, f64ToBits(1.0028200945446666));
  const p = decodePosition(x.b);
  assert.equal(layoutSize(POSITION_LAYOUT), 264);
  assert.equal(layoutOffsets(POSITION_LAYOUT).user, 56);
  assert.deepEqual([p.action, p.isCall, p.poolIsWriter, p.state, p.pauseSeen], [1, 0, 0, 1, 1]);
  assert.deepEqual([...p.quoteId], Array.from({ length: 16 }, (_, i) => 100 + i));
  assert.deepEqual([p.mint, p.user, p.tokenVault, p.usdcVault], [NVDAX, WALLET, K(5), K(6)]);
  assert.deepEqual([p.strikePerToken, p.sizeRaw, p.strikeUsdc, p.expiryTs, p.premium, p.fee, p.collateralRecorded], [140_000_000n, 5_000_000n, 7_000_000n, 1796500800n, 120_000n, 6_000n, 7_000_000n]);
  assert.deepEqual([p.epoch, p.openedTs, p.exercisedTs, p.pauseTs, p.resumeTs, p.closedTs], [9, 1796000000n, 1796500900n, 1796500950n, 1796501000n, 1796600000n]);
  assert.equal(f64FromBits(p.multBits), 1.0028200945446666);
});

test('Pool layout = 192 bytes', () => {
  const x = buf(192);
  x.u8(0, 4); x.u32(4, 12); x.i64(8, 1000n); x.i64(16, 2000n);
  const u64s = [24, 32, 40, 48, 56, 64, 72, 80, 88, 96, 104, 112, 120, 128, 136];
  u64s.forEach((o, i) => x.u64(o, BigInt(1000 + i)));
  x.u32(144, 3); x.u64(152, 42n); x.key(160, K(7));
  const p = decodePool(x.b);
  assert.equal(layoutSize(POOL_LAYOUT), 192);
  assert.deepEqual([p.epoch, p.epochStartTs, p.epochEndTs], [12, 1000n, 2000n]);
  const names = ['seniorShares', 'seniorNav', 'juniorNav', 'navStart', 'pendingUsdc', 'withdrawSharesPending', 'claimableUsdc', 'juniorPending',
    'juniorWithdrawPending', 'juniorClaimable', 'lockedUsdc', 'premiumPaidEpoch', 'premiumInEpoch', 'feesInEpoch', 'sharePriceE12'] as const;
  names.forEach((n, i) => assert.equal(p[n], BigInt(1000 + i), n));
  assert.deepEqual([p.openPositions, p.totalPositions, p.usdcVault], [3, 42n, K(7)]);
});

test('Member layout = 88 bytes and Epoch layout = 184 bytes', () => {
  const m = buf(88);
  m.u8(0, 5); m.u32(4, 6); m.key(8, WALLET); [40, 48, 56, 64, 72, 80].forEach((o, i) => m.u64(o, BigInt(10 + i)));
  const mm = decodeMember(m.b);
  assert.equal(layoutSize(MEMBER_LAYOUT), 88);
  assert.deepEqual([mm.pendingEpoch, mm.owner, mm.shares, mm.pendingDeposit, mm.pendingWithdrawShares, mm.claimable, mm.depositedTotal, mm.withdrawnTotal],
    [6, WALLET, 10n, 11n, 12n, 13n, 14n, 15n]);

  const e = buf(184);
  e.u8(0, 6); e.u32(4, 2); e.i64(8, 100n); e.i64(16, 200n); e.i64(24, 300n);
  [32, 40, 48, 56, 64, 72].forEach((o, i) => e.u64(o, BigInt(500 + i)));
  e.i64(80, -120_000_000n);
  [88, 96, 104, 112, 120, 128, 136, 144].forEach((o, i) => e.u64(o, BigInt(900 + i)));
  e.b.set(new Uint8Array(32).fill(0xab), 152);
  const ep = decodeEpoch(e.b);
  assert.equal(layoutSize(EPOCH_LAYOUT), 184);
  assert.deepEqual([ep.epoch, ep.startTs, ep.endTs, ep.rolledTs], [2, 100n, 200n, 300n]);
  assert.deepEqual([ep.navStart, ep.navEnd, ep.juniorStart, ep.seniorStart, ep.juniorEnd, ep.seniorEnd], [500n, 501n, 502n, 503n, 504n, 505n]);
  assert.equal(ep.result, -120_000_000n);
  assert.deepEqual([ep.sharePriceE12, ep.depositsConverted, ep.sharesMinted, ep.withdrawShares, ep.withdrawUsdc, ep.premiumIn, ep.premiumPaid, ep.feesIn],
    [900n, 901n, 902n, 903n, 904n, 905n, 906n, 907n]);
  assert.ok(ep.pricesHash.every((v: number) => v === 0xab));
});

test('field offsets equal the INTERFACE.md tables', () => {
  assert.deepEqual(layoutOffsets(CONFIG_LAYOUT), { tag: 0, bump: 1, deskPaused: 2, marketCount: 3, feeBps: 4, lockedBps: 6, premiumBudgetBps: 8, strikeCapBps: 10, seniorRatio: 12, _pad: 14, admin: 16, quoter: 48, operator: 80, usdcMint: 112, strikeCapMin: 144, seniorCapTotal: 152, seniorCapWallet: 160, rebalanceCap: 168, exerciseWindowS: 176, minTenorS: 184, closeCutoffS: 192, pauseGraceS: 200 });
  const pos = layoutOffsets(POSITION_LAYOUT);
  assert.deepEqual([pos.quoteId, pos.mint, pos.user, pos.tokenVault, pos.usdcVault, pos.strikePerToken, pos.expiryTs, pos.collateralRecorded, pos.epoch, pos.openedTs, pos.resumeTs, pos.multBits], [8, 24, 56, 88, 120, 152, 176, 200, 208, 216, 240, 256]);
  const pool = layoutOffsets(POOL_LAYOUT);
  assert.deepEqual([pool.epoch, pool.navStart, pool.lockedUsdc, pool.sharePriceE12, pool.openPositions, pool.totalPositions, pool.usdcVault], [4, 48, 104, 136, 144, 152, 160]);
  const ep = layoutOffsets(EPOCH_LAYOUT);
  assert.deepEqual([ep.navStart, ep.result, ep.sharePriceE12, ep.feesIn, ep.pricesHash], [32, 80, 88, 144, 152]);
});

/* ---- events ---- */
function fillEventBytes() {
  const x = buf(158);
  x.u8(0, 1); x.key(1, K(9)); x.key(33, WALLET); x.key(65, NVDAX); x.u8(97, 0);
  x.u64(98, 150_000_000n); x.u64(106, 5_000_000n); x.i64(114, 1796500800n); x.u64(122, 130_000n); x.u64(130, 6_500n);
  x.u32(138, 4); x.u64(142, f64ToBits(1.0028200945446666)); x.i64(150, 1796250000n);
  return x.b;
}

test('event decoder: Fill (158 bytes) and Roll', () => {
  const f = decodeEvent(fillEventBytes())!;
  assert.equal(f.name, 'Fill');
  assert.deepEqual([f.position, f.user, f.mint, f.action, f.strikePerToken, f.sizeRaw, f.expiryTs, f.premium, f.fee, f.epoch, f.ts],
    [K(9), WALLET, NVDAX, 0, 150_000_000n, 5_000_000n, 1796500800n, 130_000n, 6_500n, 4, 1796250000n]);
  assert.equal(f64FromBits(f.multBits), 1.0028200945446666);
  assert.equal(decodeEvent(fillEventBytes().slice(0, 157)), null, 'short payload rejected');

  const r = buf(101);
  r.u8(0, 11); r.u32(1, 3); r.u64(5, 1000_000_000n); r.u64(13, 1001_400_000n); r.i64(21, 1_400_000n); r.u64(29, 200_280_000n);
  r.u64(37, 801_120_000n); r.u64(45, 1_001_400_000_000n); r.i64(53, 1797000000n); r.b.set(new Uint8Array(32).fill(7), 61); r.i64(93, 1796600000n);
  const re = decodeEvent(r.b)!;
  assert.equal(re.name, 'Roll');
  assert.deepEqual([re.epoch, re.navStart, re.navEnd, re.result, re.juniorEnd, re.seniorEnd, re.sharePriceE12, re.nextEndTs, re.ts],
    [3, 1000_000_000n, 1001_400_000n, 1_400_000n, 200_280_000n, 801_120_000n, 1_001_400_000_000n, 1797000000n, 1796600000n]);
  assert.ok(re.pricesHash.every((v: number) => v === 7));
});

test('log parser keeps only Program data emitted by the Vita program itself', () => {
  const b64 = Buffer.from(fillEventBytes()).toString('base64');
  const other = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
  const logs = [
    'Program Ed25519SigVerify111111111111111111111111111 invoke [1]',
    'Program Ed25519SigVerify111111111111111111111111111 success',
    `Program ${PROGRAM_ID} invoke [1]`,
    'Program log: Instruction: Fill',
    'Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]',
    `Program data: ${other}`, // emitted inside the token CPI: not ours
    'Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 5000 of 190000 compute units',
    'Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success',
    `Program data: ${b64}`,
    `Program ${PROGRAM_ID} consumed 60000 of 200000 compute units`,
    `Program ${PROGRAM_ID} success`,
    'Program SomeOtherProgram11111111111111111111111111 invoke [1]',
    `Program data: ${b64}`, // a different top-level program: not ours
    'Program SomeOtherProgram11111111111111111111111111 success',
  ];
  assert.equal(extractProgramData(logs).length, 1);
  const ev = parseEvents(logs);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].name, 'Fill');
  // split payload across two slices on one line
  const raw = fillEventBytes();
  const split = [`Program ${PROGRAM_ID} invoke [1]`, `Program data: ${Buffer.from(raw.slice(0, 1)).toString('base64')} ${Buffer.from(raw.slice(1)).toString('base64')}`, `Program ${PROGRAM_ID} success`];
  assert.equal(parseEvents(split)[0].premium, 130_000n);
});

/* ---- instruction builders ---- */
test('Fill accounts: 18 in INTERFACE order, user signer, instructions sysvar last', async () => {
  const quoteId = new Uint8Array(16).fill(9);
  const position = await findPosition(quoteId);
  const x = await positionAccounts({ position, mint: NVDAX, user: WALLET });
  const i = fillIx(x);
  assert.equal(i.accounts!.length, 18);
  assert.equal(i.accounts![0].address, WALLET);
  assert.equal(i.accounts![0].role, AccountRole.WRITABLE_SIGNER);
  assert.equal(i.accounts![1].address, await findConfig());
  assert.equal(i.accounts![5].address, position);
  assert.equal(i.accounts![8].address, await findPool());
  assert.equal(i.accounts![17].address, INSTRUCTIONS_SYSVAR);
  assert.deepEqual([...i.data!], [4]);
  const e = exerciseIx(WALLET, x);
  assert.equal(e.accounts!.length, 15);
  assert.deepEqual([...e.data!], [6]);
  const s = settleOrCollectIx(10, WALLET, x);
  assert.equal(s.accounts!.length, 18);
  assert.equal(s.accounts![11].address, WALLET);
  assert.equal(s.accounts![11].role, AccountRole.WRITABLE);
});

test('NotePaused takes 3 accounts (position, mint, config); InitConfig takes program_data as account 8', async () => {
  const n = await notePauseIx(7, K(9), NVDAX);
  assert.deepEqual(n.accounts!.map((a) => a.address), [K(9), NVDAX, await findConfig()]);
  assert.equal(n.accounts![0].role, AccountRole.WRITABLE);
  const init = await initConfigIx({ admin: WALLET, quoter: K(2), operator: K(3), feeBps: 500, epochEndTs: 1796500800n });
  assert.equal(init.accounts!.length, 9);
  assert.equal(init.accounts![8].address, await findProgramData());
  assert.equal(init.data!.length, 1 + 32 + 32 + 2 + 8);
  assert.notEqual(await findProgramData(), BPF_UPGRADEABLE_LOADER);
});

test('PoolRoll data: tag, i64, hash, n, u64 prices; accounts per market', async () => {
  const hash = new Uint8Array(32).fill(5);
  const r = await poolRollIx({ operator: WALLET, poolEpoch: 3, nextEpochEndTs: 1797105600n, pricesHash: hash, markets: [{ mint: NVDAX }, { mint: K(8) }], prices: [151_416_412n, 2n] });
  const d = r.data!;
  assert.equal(d[0], 17);
  assert.equal(le64(new Uint8Array(d), 1), 1797105600n);
  assert.deepEqual([...d.slice(9, 41)], [...hash]);
  assert.equal(d[41], 2);
  assert.equal(le64(new Uint8Array(d), 42), 151_416_412n);
  assert.equal(le64(new Uint8Array(d), 50), 2n);
  assert.equal(d.length, 58);
  assert.equal(r.accounts!.length, 6 + 4);
  assert.equal(r.accounts![3].address, await findEpoch(3));
});

test('fee and strike_usdc integer math', () => {
  assert.equal(feeOf(139_500n, 500), 6_975n);
  assert.equal(feeOf(1n, 500), 0n);
  assert.equal(strikeUsdcOf(165_465_330n, 5_000_000n), 8_273_266n); // floor(165.46533 × 0.05 × 1e6)
});
