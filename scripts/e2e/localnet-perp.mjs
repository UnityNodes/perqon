// End-to-end for the perpetual (everlasting) capped-call book on a local validator.
// Self-contained: no server. The quoter signs perp quotes in-script (like lib.mjs
// quoteIxs), the holder/operator submit the instructions, and on-chain state is read
// back and checked against the program's own math. Covers:
//   init_config -> seed the book -> open -> one funding step -> settle,
//   then a second position drained by funding and liquidated.
// Run after scripts/localnet.sh (fresh --reset state, current vita.so).
import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import { PublicKey, SystemProgram, Ed25519Program, TransactionInstruction } from '@solana/web3.js';
import {
  conn, PROGRAM, T22, TOKEN, ATA, LOADER, IXS, USDC, NVDAX, U,
  quoter, operator, alice, bob,
  configPda, poolPda, poolUsdc, pda, ata, u64, i64, u16, w, r, ix,
  send, now, sleep, data, bal, check,
} from './lib.mjs';

const stamp = () => new Date().toISOString().slice(11, 19);
const ED25519 = new PublicKey('Ed25519SigVerify111111111111111111111111111');

const bookPda = pda(Buffer.from('perpbook'));
const posPda = (id) => pda(Buffer.from('perp'), Buffer.from(id));
const bookUsdc = ata(bookPda, USDC, TOKEN);

const OFF = { version: 0, program: 1, mint: 33, kind: 65, strike: 66, cap: 74, size: 82, mark: 90, spot: 98, wallet: 106, validUntil: 138, quoteId: 146, position: 162 };
const PERP_QUOTE_LEN = 194;

/** 194-byte perp quote (server/src/program.ts encodePerpQuote), signed by the quoter. */
function perpQuote({ kind, mint, strike, cap, size, mark, spot, wallet, validUntil, id, position }) {
  const b = Buffer.alloc(PERP_QUOTE_LEN);
  b.writeUInt8(1, OFF.version);
  PROGRAM.toBuffer().copy(b, OFF.program);
  mint.toBuffer().copy(b, OFF.mint);
  b.writeUInt8(kind, OFF.kind);
  b.writeBigUInt64LE(BigInt(strike), OFF.strike);
  b.writeBigUInt64LE(BigInt(cap), OFF.cap);
  b.writeBigUInt64LE(BigInt(size), OFF.size);
  b.writeBigUInt64LE(BigInt(mark), OFF.mark);
  b.writeBigUInt64LE(BigInt(spot), OFF.spot);
  (wallet ?? PublicKey.default).toBuffer().copy(b, OFF.wallet);
  b.writeBigInt64LE(BigInt(validUntil), OFF.validUntil);
  Buffer.from(id).copy(b, OFF.quoteId);
  (position ?? PublicKey.default).toBuffer().copy(b, OFF.position);
  const sig = nacl.sign.detached(b, quoter.secretKey);
  const ed = Ed25519Program.createInstructionWithPublicKey({ publicKey: quoter.publicKey.toBytes(), message: b, signature: sig });
  return { msg: b, ed };
}

// program math, mirrored for the checks (server/src/perpopt.ts, program/src/perp.rs)
const TOKEN_UNIT = 100_000_000n, PERIOD = 86_400n;
const intrinsicPt = (spot, strike, cap) => { const i = spot > strike ? spot - strike : 0n; return i < cap ? i : cap; };
const usdcOf = (perToken, size) => (perToken * size) / TOKEN_UNIT;
const fundingDue = (mark, intrinsic, size, dt) => { if (dt <= 0n) return 0n; const ex = mark > intrinsic ? mark - intrinsic : 0n; return (ex * size * dt) / (TOKEN_UNIT * PERIOD); };

const book = async () => {
  const d = await data(bookPda);
  return { openCount: d.readUInt32LE(4), reserved: d.readBigUInt64LE(16), marginHeld: d.readBigUInt64LE(24) };
};
const posView = async (p) => {
  const d = await data(p);
  return { state: d[2], strike: d.readBigUInt64LE(84), cap: d.readBigUInt64LE(92), size: d.readBigUInt64LE(100), margin: d.readBigUInt64LE(108), reserved: d.readBigUInt64LE(116), fundingPaid: d.readBigUInt64LE(124), lastFundingTs: d.readBigInt64LE(132) };
};

async function main() {
  const t0 = await now();
  const [programData] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER);

  console.log(stamp(), '1. init_config (quoter, operator, USDC mint) unless it already exists');
  if (!(await data(configPda))) {
    // admin must be the program's upgrade authority (localnet.sh sets admin.json)
    const { admin } = await import('./lib.mjs');
    await send([ix([w(admin.publicKey, true), w(configPda), w(poolPda), r(USDC), w(poolUsdc), r(TOKEN), r(ATA), r(SystemProgram.programId), r(programData)],
      Buffer.concat([Buffer.from([0]), quoter.publicKey.toBuffer(), operator.publicKey.toBuffer(), u16(500), i64(t0 + 100000)]))], admin);
  }
  check(!!(await data(configPda)), 'config exists; quoter and operator are set');

  console.log(stamp(), '2. operator seeds the perp book with 50 USDC');
  const opUsdc0 = await bal(ata(operator.publicKey, USDC, TOKEN));
  check(opUsdc0 >= 50n * U, `operator has ${Number(opUsdc0) / 1e6} USDC to seed`);
  await send([ix([
    w(operator.publicKey, true), r(configPda), w(bookPda), w(bookUsdc), w(ata(operator.publicKey, USDC, TOKEN)),
    r(USDC), r(TOKEN), r(ATA), r(SystemProgram.programId),
  ], Buffer.concat([Buffer.from([20]), u64(50n * U)]))], operator);
  check((await bal(bookUsdc)) === 50n * U, 'book vault holds 50 USDC');
  check((await book()).openCount === 0, 'book open_count 0');

  console.log(stamp(), '3. alice opens a perpetual call: strike 150, cap 50/token, size 0.05, margin 10 USDC');
  const strike = 150n * U, cap = 50n * U, size = 5_000_000n, margin = 10n * U;
  const id = crypto.randomBytes(16);
  const pos = posPda(id);
  const q = perpQuote({ kind: 0, mint: NVDAX, strike, cap, size, mark: 0n, spot: 0n, wallet: alice.publicKey, validUntil: (await now()) + 45, id, position: null });
  const a0 = await bal(ata(alice.publicKey, USDC, TOKEN));
  await send([q.ed, ix([
    w(alice.publicKey, true), r(configPda), w(bookPda), w(pos), w(bookUsdc), w(ata(alice.publicKey, USDC, TOKEN)),
    r(USDC), r(TOKEN), r(SystemProgram.programId), r(IXS),
  ], Buffer.concat([Buffer.from([21]), u64(margin)]))], alice);
  let pv = await posView(pos);
  check(pv.state === 0, 'position open');
  check(pv.reserved === usdcOf(cap, size) && pv.reserved === 2_500_000n, 'reserved = cap*size = 2.5 USDC');
  check(pv.margin === margin, 'margin = 10 USDC');
  let bk = await book();
  check(bk.reserved === 2_500_000n && bk.marginHeld === margin && bk.openCount === 1, 'book: reserved 2.5, margin_held 10, open_count 1');
  check(a0 - (await bal(ata(alice.publicKey, USDC, TOKEN))) === margin, 'alice paid 10 USDC margin');
  check((await bal(bookUsdc)) === 50n * U + margin, 'book vault up by the margin');

  console.log(stamp(), '4. one funding step (operator): spot 160 -> intrinsic 10, mark 12 -> extrinsic 2/token');
  const openTs = pv.lastFundingTs;
  await sleep(4000);
  const qf = perpQuote({ kind: 1, mint: NVDAX, strike: 0n, cap: 0n, size: 0n, mark: 12n * U, spot: 160n * U, wallet: null, validUntil: (await now()) + 45, id, position: pos });
  await send([qf.ed, ix([
    r(operator.publicKey, true), r(configPda), w(bookPda), w(pos), r(IXS),
  ], Buffer.from([22]))], operator);
  pv = await posView(pos);
  const dt = pv.lastFundingTs - openTs;
  const expected = fundingDue(12n * U, 10n * U, size, dt);
  check(expected > 0n, `charged over dt=${dt}s`);
  check(pv.fundingPaid === expected, `funding_paid ${pv.fundingPaid} = funding_due(${dt}s) ${expected}`);
  check(pv.margin === margin - expected, 'margin down by exactly the funding');
  check((await book()).marginHeld === margin - expected, 'book margin_held down by the funding');

  console.log(stamp(), '5. alice settles at spot 170 -> intrinsic 20/token -> payout 1.0 USDC + leftover margin');
  const leftover = pv.margin;
  const aBefore = await bal(ata(alice.publicKey, USDC, TOKEN));
  const vBefore = await bal(bookUsdc);
  const qs = perpQuote({ kind: 2, mint: NVDAX, strike: 0n, cap: 0n, size: 0n, mark: 0n, spot: 170n * U, wallet: alice.publicKey, validUntil: (await now()) + 45, id, position: pos });
  await send([qs.ed, ix([
    w(alice.publicKey, true), r(configPda), w(bookPda), w(pos), w(bookUsdc), w(ata(alice.publicKey, USDC, TOKEN)),
    r(USDC), r(TOKEN), r(IXS),
  ], Buffer.from([23]))], alice);
  pv = await posView(pos);
  const payout = 1_000_000n;
  check(pv.state === 1, 'position closed');
  check((await bal(ata(alice.publicKey, USDC, TOKEN))) - aBefore === payout + leftover, `alice got payout 1.0 + leftover ${Number(leftover) / 1e6} USDC`);
  check(vBefore - (await bal(bookUsdc)) === payout + leftover, 'book vault paid exactly that');
  bk = await book();
  check(bk.reserved === 0n && bk.marginHeld === 0n && bk.openCount === 0, 'book: reserve released, margin cleared, open_count 0');

  console.log(stamp(), '6. a second position drained by funding, then liquidated');
  const id2 = crypto.randomBytes(16);
  const pos2 = posPda(id2);
  const tinyMargin = 100n; // 0.0001 USDC
  const qo2 = perpQuote({ kind: 0, mint: NVDAX, strike, cap, size, mark: 0n, spot: 0n, wallet: bob.publicKey, validUntil: (await now()) + 45, id: id2, position: null });
  await send([qo2.ed, ix([
    w(bob.publicKey, true), r(configPda), w(bookPda), w(pos2), w(bookUsdc), w(ata(bob.publicKey, USDC, TOKEN)),
    r(USDC), r(TOKEN), r(SystemProgram.programId), r(IXS),
  ], Buffer.concat([Buffer.from([21]), u64(tinyMargin)]))], bob);
  check((await posView(pos2)).margin === tinyMargin, 'bob opened with 0.0001 USDC margin');
  // liquidating an in-margin position is rejected (BadState 6014)
  let rejected = false;
  try { await send([ix([r(bob.publicKey, true), r(configPda), w(bookPda), w(pos2)], Buffer.from([24]))], bob); } catch { rejected = true; }
  check(rejected, 'liquidation of an in-margin position is refused');
  // funding at the money with a high mark drains the tiny margin to 0
  await sleep(6000);
  const qf2 = perpQuote({ kind: 1, mint: NVDAX, strike: 0n, cap: 0n, size: 0n, mark: 50n * U, spot: 150n * U, wallet: null, validUntil: (await now()) + 45, id: id2, position: pos2 });
  await send([qf2.ed, ix([r(operator.publicKey, true), r(configPda), w(bookPda), w(pos2), r(IXS)], Buffer.from([22]))], operator);
  check((await posView(pos2)).margin === 0n, 'funding drained the margin to 0');
  await send([ix([r(bob.publicKey, true), r(configPda), w(bookPda), w(pos2)], Buffer.from([24]))], bob);
  check((await posView(pos2)).state === 2, 'position liquidated');
  check((await book()).openCount === 0, 'book open_count back to 0');

  console.log(stamp(), 'PERP E2E OK');
}

main().catch((e) => { console.error(stamp(), e); process.exit(1); });
