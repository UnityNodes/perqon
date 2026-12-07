// Cross-check: every instruction builder in src/lib/tx.js against server/src/program.ts (the
// desk's byte-exact client) for the same inputs: program id, account order, roles and data
// bytes. Node 24 strips the TypeScript types, so the server module is imported as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAddressDecoder, getAddressEncoder, address } from '@solana/kit';
import * as tx from '../src/lib/tx.js';

const serverFile = fileURLToPath(new URL('../../server/src/program.ts', import.meta.url));
const serverDeps = fileURLToPath(new URL('../../server/node_modules/@solana/kit', import.meta.url));
let srv = null;
let why = '';
if (!existsSync(serverFile)) why = 'server/src/program.ts not found';
else if (!existsSync(serverDeps)) why = 'server dependencies are not installed (run npm install in server/)';
else {
  try {
    srv = await import(pathToFileURL(serverFile).href);
  } catch (e) {
    why = `server/src/program.ts did not load under this Node (${e.message})`;
  }
}
const skip = srv ? false : why;

const dec = getAddressDecoder();
const enc = getAddressEncoder();
const key = (n) => dec.decode(new Uint8Array(32).fill(n));
const USER = key(7);
const QUOTER = key(9);
const OPERATOR = key(11);
const ADMIN = key(13);
const NVDAX = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const qid = Uint8Array.from({ length: 16 }, (_, i) => 200 - i);
const ctx = { programId: tx.PROGRAMS.vita, usdcMint: tx.USDC_MINT };

const hex = (b) => Buffer.from(b).toString('hex');
const flat = (ix) => ({
  program: String(ix.programAddress),
  accounts: ix.accounts.map((a) => `${a.address}:${a.role}`),
  data: hex(ix.data),
});
const same = (mine, theirs, what) => assert.deepEqual(flat(mine), flat(theirs), `${what} differs from server/src/program.ts`);

const quoteFields = (over = {}) => ({
  version: 1,
  program: tx.PROGRAMS.vita,
  mint: NVDAX,
  action: tx.ACTION.UserSellsCall,
  strikePerToken: 165_465_000n,
  sizeRaw: 5_000_000n,
  expiryTs: 1_796_328_000n,
  premium: 142_500n,
  wallet: USER,
  epoch: 1,
  validUntil: 1_796_301_645n,
  quoteId: qid,
  ...over,
});

test('cross-check: quote bytes and the Ed25519 instruction data', { skip }, () => {
  const mineQ = tx.encodeQuote(quoteFields());
  const theirQ = srv.encodeQuote(quoteFields({ position: srv.ZERO_PUBKEY }));
  assert.equal(hex(mineQ), hex(theirQ));
  const posQ = quoteFields({ action: tx.ACTION.Close, position: key(21) });
  assert.equal(hex(tx.encodeQuote(posQ)), hex(srv.encodeQuote(posQ)));
  const sig = Uint8Array.from({ length: 64 }, (_, i) => (i * 7) & 255);
  const mine = tx.ed25519Data(Uint8Array.from(enc.encode(address(QUOTER))), sig, mineQ);
  const theirs = srv.ed25519IxData(Uint8Array.from(enc.encode(address(QUOTER))), sig, theirQ);
  assert.equal(hex(mine), hex(theirs));
});

test('cross-check: PDAs, ATAs and the ProgramData address', { skip }, async () => {
  assert.equal((await tx.pdas.config()).address, await srv.findConfig(ctx.programId));
  assert.equal((await tx.pdas.pool()).address, await srv.findPool(ctx.programId));
  assert.equal((await tx.pdas.market(NVDAX)).address, await srv.findMarket(NVDAX, ctx.programId));
  assert.equal((await tx.pdas.position(qid)).address, await srv.findPosition(qid, ctx.programId));
  assert.equal((await tx.pdas.member(USER)).address, await srv.findMember(USER, ctx.programId));
  assert.equal((await tx.pdas.epoch(3)).address, await srv.findEpoch(3, ctx.programId));
  assert.equal((await tx.pdas.programData()).address, await srv.findProgramData(ctx.programId));
  assert.equal(await tx.tokenAta(USER, NVDAX), await srv.xstockAta(USER, NVDAX));
  assert.equal(await tx.usdcAta(USER), await srv.usdcAta(USER, tx.USDC_MINT));
});

test('cross-check: Fill and Close', { skip }, async () => {
  const position = (await tx.pdas.position(qid)).address;
  const x = await srv.positionAccounts({ position, mint: NVDAX, user: USER }, ctx);
  same(await tx.fillIx({ user: USER, quote: { ...quoteFields(), position: null } }), srv.fillIx(x, ctx), 'Fill');
  same(await tx.closeIx({ user: USER, quote: { ...quoteFields({ action: 4 }), position } }), srv.closeIx(x, ctx), 'Close');
});

test('cross-check: Exercise, Settle, Collect, NotePaused, NoteResumed', { skip }, async () => {
  const position = (await tx.pdas.position(qid)).address;
  const x = await srv.positionAccounts({ position, mint: NVDAX, user: USER }, ctx);
  const p = { address: position, mint: NVDAX, user: USER };
  same(await tx.exerciseIx({ signer: USER, position: p }), srv.exerciseIx(USER, x, ctx), 'Exercise (user signs)');
  same(await tx.exerciseIx({ signer: OPERATOR, position: p }), srv.exerciseIx(OPERATOR, x, ctx), 'Exercise (operator signs)');
  same(await tx.settleIx({ caller: OPERATOR, position: p }), srv.settleOrCollectIx(9, OPERATOR, x, ctx), 'Settle');
  same(await tx.collectIx({ caller: USER, position: p }), srv.settleOrCollectIx(10, USER, x, ctx), 'Collect');
  same(await tx.notePausedIx({ position: p }), await srv.notePauseIx(7, position, NVDAX, ctx), 'NotePaused');
  same(await tx.noteResumedIx({ position: p }), await srv.notePauseIx(8, position, NVDAX, ctx), 'NoteResumed');
  // stored vaults that are not the derived ATAs must be used as stored
  const tv = key(31), uv = key(33);
  const xs = await srv.positionAccounts({ position, mint: NVDAX, user: USER, tokenVault: tv, usdcVault: uv }, ctx);
  same(await tx.exerciseIx({ signer: USER, position: { ...p, tokenVault: tv, usdcVault: uv } }), srv.exerciseIx(USER, xs, ctx), 'Exercise with stored vaults');
});

test('cross-check: PoolDeposit, PoolRequestWithdraw, PoolClaim', { skip }, async () => {
  for (const epochRecord of [(await tx.pdas.pool()).address, (await tx.pdas.epoch(4)).address]) {
    same(await tx.poolDepositIx({ owner: USER, amount: 25_000_000n, epochRecord }), await srv.poolDepositIx({ owner: USER, amount: 25_000_000n, epochRecord }, ctx), 'PoolDeposit');
    same(await tx.poolRequestWithdrawIx({ owner: USER, shares: 1_234_567n, epochRecord }), await srv.poolRequestWithdrawIx({ owner: USER, shares: 1_234_567n, epochRecord }, ctx), 'PoolRequestWithdraw');
    same(await tx.poolClaimIx({ owner: USER, epochRecord }), await srv.poolClaimIx({ owner: USER, epochRecord }, ctx), 'PoolClaim');
  }
});

test('cross-check: admin instructions', { skip }, async () => {
  same(
    await tx.initConfigIx({ admin: ADMIN, quoter: QUOTER, operator: OPERATOR, feeBps: 500, epochEndTs: 1_796_900_000n }),
    await srv.initConfigIx({ admin: ADMIN, quoter: QUOTER, operator: OPERATOR, feeBps: 500, epochEndTs: 1_796_900_000n }, ctx),
    'InitConfig',
  );
  const cfg = {
    newAdmin: ADMIN, quoter: QUOTER, operator: OPERATOR, feeBps: 500, lockedBps: 5000, premiumBudgetBps: 200, strikeCapBps: 1000,
    seniorRatio: 4, strikeCapMin: 100_000_000n, seniorCapTotal: 10_000_000_000n, seniorCapWallet: 1_000_000_000n, rebalanceCap: 500_000_000n,
    exerciseWindowS: 1800n, minTenorS: 300n, closeCutoffS: 60n, pauseGraceS: 86400n,
  };
  same(await tx.setConfigIx({ admin: ADMIN, ...cfg }), await srv.setConfigIx(ADMIN, cfg, ctx), 'SetConfig');
  for (const enabled of [true, false]) {
    same(
      await tx.setMarketIx({ admin: ADMIN, mint: NVDAX, enabled, minSizeRaw: 1_000_000n, maxSizeRaw: 10_000_000n }),
      await srv.setMarketIx({ admin: ADMIN, mint: NVDAX, enabled, minSizeRaw: 1_000_000n, maxSizeRaw: 10_000_000n }, ctx),
      'SetMarket',
    );
    same(await tx.setDeskPausedIx({ admin: ADMIN, paused: enabled }), await srv.setDeskPausedIx(ADMIN, enabled, ctx), 'SetDeskPaused');
  }
  same(await tx.juniorDepositIx({ admin: ADMIN, amount: 50_000_000n }), await srv.juniorIx(14, ADMIN, 50_000_000n, ctx), 'JuniorDeposit');
  same(await tx.juniorClaimIx({ admin: ADMIN }), await srv.juniorIx(16, ADMIN, null, ctx), 'JuniorClaim');
  same(await tx.juniorWithdrawRequestIx({ admin: ADMIN, amount: 7_000_000n }), await srv.juniorWithdrawRequestIx(ADMIN, 7_000_000n, ctx), 'JuniorWithdrawRequest');
});

test('cross-check: compute budget price', { skip }, () => {
  same(tx.computeUnitPriceIx(12_345), srv.computeUnitPriceIx(12_345), 'SetComputeUnitPrice');
});

test('cross-check: program error texts the UI shows match the server table', { skip }, () => {
  for (const [code, [, text]] of Object.entries(srv.PROGRAM_ERRORS)) {
    const mine = tx.programErrorText(Number(code), 'NVDAx');
    assert.equal(mine, text.replace('{TICKER}', 'NVDAx'), `error ${code}`);
  }
});

test('cross-check: quote sign-in and referral texts match the server byte for byte', { skip }, async () => {
  const { sessionMessage, referralMessage } = await import('../src/lib/api.js');
  const session = await import(pathToFileURL(fileURLToPath(new URL('../../server/src/session.ts', import.meta.url))).href);
  for (const exp of [1_796_300_000, 1_800_000_123]) {
    assert.equal(sessionMessage(USER, tx.PROGRAMS.vita, exp), session.sessionMessage(USER, tx.PROGRAMS.vita, exp));
  }
  // server/src/indexer.ts uses TypeScript parameter properties, which Node can't strip, so its
  // referralMessage (indexer.ts:316) is checked as a golden string; /api/config.referralMessageFormat says the same
  assert.equal(referralMessage('4JLN', USER, 'abcDEF123456'), `Perqon referral. Invited by 4JLN. Wallet ${USER}. Nonce abcDEF123456`);
});
