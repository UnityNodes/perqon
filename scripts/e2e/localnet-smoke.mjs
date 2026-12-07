// Smoke test of the Vita program on a real local validator (scripts/localnet.sh):
// init (admin = upgrade authority), markets, junior tranche, first roll, a
// covered call the pool exercises, a put bought from the pool and exercised by
// the user, settle of both, a close, and a senior deposit.
// Keys: throwaway localnet keys from ~/stoptest/localnet-keys (WSL).
//
//   node localnet-smoke.mjs            (needs ~7 minutes: real clock, 5 min tenor)

import fs from 'node:fs';
import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  Ed25519Program, ComputeBudgetProgram, sendAndConfirmTransaction,
} from '@solana/web3.js';

const RPC = process.env.RPC_URL || 'http://127.0.0.1:8899';
const KEYS = process.env.KEYS_DIR || '//wsl.localhost/Ubuntu-22.04/root/stoptest/localnet-keys';
const conn = new Connection(RPC, 'confirmed');

const PROGRAM = new PublicKey('CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M');
const T22 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const IXS = new PublicKey('Sysvar1nstructions1111111111111111111111111');
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const MINTS = ['Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W'].map((s) => new PublicKey(s));
const NVDAX = MINTS[0];
const U = 1_000_000n;
const TOK = 100_000_000n;

const kp = (n) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${KEYS}/${n}.json`, 'utf8'))));
const admin = kp('admin'), quoter = kp('quoter'), operator = kp('operator'), alice = kp('alice'), bob = kp('bob');

const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const configPda = pda(Buffer.from('config'));
const poolPda = pda(Buffer.from('pool'));
const marketPda = (m) => pda(Buffer.from('market'), m.toBuffer());
const posPda = (id) => pda(Buffer.from('pos'), Buffer.from(id));
const memberPda = (o) => pda(Buffer.from('member'), o.toBuffer());
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const epochPda = (n) => pda(Buffer.from('epoch'), u32le(n));
const ata = (owner, mint, tp) => PublicKey.findProgramAddressSync([owner.toBuffer(), tp.toBuffer(), mint.toBuffer()], ATA)[0];
const poolUsdc = ata(poolPda, USDC, TOKEN);
const poolTok = (m) => ata(poolPda, m, T22);

const w = (k, s = false) => ({ pubkey: k, isSigner: s, isWritable: true });
const r = (k, s = false) => ({ pubkey: k, isSigner: s, isWritable: false });
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(data) });

async function send(ixs, payer, ...signers) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  try {
    return await sendAndConfirmTransaction(conn, tx, [payer, ...signers], { commitment: 'confirmed' });
  } catch (e) {
    const logs = e.transactionLogs || (e.getLogs ? await e.getLogs(conn).catch(() => null) : null);
    console.error('TX FAILED', e.message, logs);
    throw e;
  }
}
async function expectFail(code, ixs, payer) {
  try {
    await send(ixs, payer);
  } catch (e) {
    const hex = `0x${code.toString(16)}`;
    if (String(e.message).includes(hex) || JSON.stringify(e.transactionLogs || '').includes(hex)) { console.log(`  ok: failed with ${code}`); return; }
    throw new Error(`expected ${code}, got ${e.message}`);
  }
  throw new Error(`expected failure ${code}`);
}
const now = async () => Number((await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const data = async (k) => (await conn.getAccountInfo(k, 'confirmed'))?.data;
const bal = async (k) => { const d = await data(k); return d ? d.readBigUInt64LE(64) : 0n; };
const check = (cond, msg) => { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); console.log(`  ok: ${msg}`); };

// --------------------------------------------------------------- quotes
let qn = 0;
async function quoteIxs(q) {
  const id = crypto.randomBytes(16);
  const pool = await data(poolPda);
  const t = await now();
  const msg = Buffer.concat([
    Buffer.from([1]), PROGRAM.toBuffer(), q.mint.toBuffer(), Buffer.from([q.action]),
    u64(q.strike), u64(q.size), i64(q.expiry), u64(q.premium), q.wallet.toBuffer(),
    u32le(pool.readUInt32LE(4)), i64(t + 45), id, (q.position || PublicKey.default).toBuffer(),
  ]);
  if (msg.length !== 190) throw new Error('quote length');
  const signature = nacl.sign.detached(msg, quoter.secretKey);
  const ed = Ed25519Program.createInstructionWithPublicKey({ publicKey: quoter.publicKey.toBytes(), message: msg, signature });
  const position = q.position || posPda(id);
  const keys = [
    w(q.wallet, true), r(configPda), w(marketPda(q.mint)), r(q.mint), r(USDC), w(position),
    w(ata(position, q.mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(q.mint)),
    w(ata(q.wallet, q.mint, T22)), w(ata(q.wallet, USDC, TOKEN)), r(T22), r(TOKEN), r(ATA), r(SystemProgram.programId), r(IXS),
  ];
  qn++;
  return { ixs: [ed, ix(keys, [q.action === 4 ? 5 : 4])], position };
}
async function positionKeys(position) {
  const d = await data(position);
  return { user: new PublicKey(d.subarray(56, 88)), mint: new PublicKey(d.subarray(24, 56)), state: d[5] };
}
async function exerciseIx(signer, position) {
  const { user, mint } = await positionKeys(position);
  return ix([w(signer, true), r(configPda), w(marketPda(mint)), r(mint), r(USDC), w(position),
    w(ata(position, mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(mint)),
    w(ata(user, mint, T22)), w(ata(user, USDC, TOKEN)), r(T22), r(TOKEN)], [6]);
}
async function finishIx(caller, position, settle) {
  const { user, mint } = await positionKeys(position);
  return ix([w(caller, true), r(configPda), w(marketPda(mint)), r(mint), r(USDC), w(position),
    w(ata(position, mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(mint)),
    w(user), w(ata(user, mint, T22)), w(ata(user, USDC, TOKEN)), r(T22), r(TOKEN), r(ATA), r(SystemProgram.programId)],
  [settle ? 9 : 10]);
}
function rollIx(epoch, nextEnd, prices) {
  const keys = [w(operator.publicKey, true), r(configPda), w(poolPda), w(epochPda(epoch)), r(poolUsdc), r(SystemProgram.programId)];
  for (const m of MINTS) keys.push(w(marketPda(m)), r(poolTok(m)));
  return ix(keys, Buffer.concat([Buffer.from([17]), i64(nextEnd), crypto.createHash('sha256').update('snapshot').digest(), Buffer.from([prices.length]), ...prices.map(u64)]));
}

// --------------------------------------------------------------- run
async function main() {
  console.log('RPC', RPC);
  const t0 = await now();
  const [programData] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER);
  console.log('1. init_config (admin must be upgrade authority)');
  const initKeys = (signer) => [w(signer, true), w(configPda), w(poolPda), r(USDC), w(poolUsdc), r(TOKEN), r(ATA), r(SystemProgram.programId), r(programData)];
  const initData = Buffer.concat([Buffer.from([0]), quoter.publicKey.toBuffer(), operator.publicKey.toBuffer(), u16(500), i64(t0 + 40)]);
  await expectFail(6012, [ix(initKeys(alice.publicKey), initData)], alice);
  await send([ix(initKeys(admin.publicKey), initData)], admin);

  console.log('2. set_market x3');
  for (const m of MINTS) {
    await send([ix([w(admin.publicKey, true), w(configPda), w(marketPda(m)), r(m), r(poolPda), w(poolTok(m)), r(T22), r(ATA), r(SystemProgram.programId)],
      Buffer.concat([Buffer.from([2, 1]), u64(TOK / 100n), u64(TOK / 10n)]))], admin);
  }
  console.log('3. junior deposit 200 USDC');
  await send([ix([w(admin.publicKey, true), r(configPda), w(poolPda), w(ata(admin.publicKey, USDC, TOKEN)), w(poolUsdc), r(USDC), r(TOKEN)],
    Buffer.concat([Buffer.from([14]), u64(200n * U)]))], admin);

  console.log('4. lower min tenor to 5 min for the localnet run (set_config)');
  const cfg = Buffer.concat([Buffer.from([1]), admin.publicKey.toBuffer(), quoter.publicKey.toBuffer(), operator.publicKey.toBuffer(),
    u16(500), u16(6000), u16(500), u16(1000), u16(5), u64(100n * U), u64(1000n * U), u64(100n * U), u64(200n * U),
    i64(1800), i64(300), i64(60), i64(86400)]);
  await send([ix([w(admin.publicKey, true), w(configPda)], cfg)], admin);

  console.log('5. roll epoch 0 -> 1');
  while ((await now()) <= t0 + 41) await sleep(2000);
  await send([rollIx(0, (await now()) + 7 * 86400, [180n * U, 230n * U, 680n * U])], operator);
  const pool = await data(poolPda);
  check(pool.readUInt32LE(4) === 1, 'epoch 1');
  check(pool.readBigUInt64LE(40) === 200n * U, 'junior NAV 200');

  const expiry = (await now()) + 330;
  console.log('6. alice writes a covered call, bob buys a put, alice writes and closes another call');
  const aliceTok0 = await bal(ata(alice.publicKey, NVDAX, T22));
  const cc = await quoteIxs({ mint: NVDAX, action: 0, strike: 200n * U, size: 5_000_000n, premium: 400_000n, expiry, wallet: alice.publicKey });
  const sigFill = await send(cc.ixs, alice);
  const tx = await conn.getTransaction(sigFill, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  console.log(`  fill: ${tx.meta.computeUnitsConsumed} CU, ${tx.transaction.message.serialize().length + 1 + 64 * tx.transaction.signatures.length} bytes incl. compute-limit ix`);
  check((await bal(ata(alice.publicKey, NVDAX, T22))) === aliceTok0 - 5_000_000n, 'alice NVDAx locked in the position');
  const put = await quoteIxs({ mint: NVDAX, action: 3, strike: 180n * U, size: 5_000_000n, premium: 250_000n, expiry, wallet: bob.publicKey });
  await send(put.ixs, bob);
  const cc2 = await quoteIxs({ mint: NVDAX, action: 0, strike: 210n * U, size: 1_000_000n, premium: 100_000n, expiry, wallet: alice.publicKey });
  await send(cc2.ixs, alice);
  const close = await quoteIxs({ mint: NVDAX, action: 4, strike: 210n * U, size: 1_000_000n, premium: 50_000n, expiry, wallet: alice.publicKey, position: cc2.position });
  await send(close.ixs, alice);
  check((await positionKeys(cc2.position)).state === 4, 'second call closed');

  console.log('7. bob deposits 50 USDC into the senior tranche');
  await send([ix([w(bob.publicKey, true), r(configPda), w(poolPda), w(memberPda(bob.publicKey)), r(poolPda), w(ata(bob.publicKey, USDC, TOKEN)), w(poolUsdc), r(USDC), r(TOKEN), r(SystemProgram.programId)],
    Buffer.concat([Buffer.from([11]), u64(50n * U)]))], bob);
  check((await data(poolPda)).readBigUInt64LE(56) === 50n * U, 'pending deposit 50');

  console.log(`8. wait for expiry (${expiry - (await now())} s)`);
  await expectFail(6009, [await exerciseIx(operator.publicKey, cc.position)], operator);
  while ((await now()) < expiry + 2) await sleep(5000);
  await send([await exerciseIx(operator.publicKey, cc.position)], operator);
  await send([await exerciseIx(bob.publicKey, put.position)], bob);
  const aliceUsdc0 = await bal(ata(alice.publicKey, USDC, TOKEN));
  await send([await finishIx(bob.publicKey, cc.position, true)], bob);
  await send([await finishIx(alice.publicKey, put.position, true)], alice);
  check((await positionKeys(cc.position)).state === 2 && (await positionKeys(put.position)).state === 2, 'both settled');
  check((await bal(ata(alice.publicKey, USDC, TOKEN))) === aliceUsdc0 + 10n * U, 'alice received the 10 USDC strike');
  check((await bal(poolTok(NVDAX))) === 10_000_000n, 'pool holds 0.05 (call) + 0.05 (put) NVDAx');
  check((await data(poolPda)).readUInt32LE(144) === 0, 'no open positions');
  console.log('SMOKE OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
