// End-to-end on a local validator with the real server running:
//   setup (admin) -> the server's keeper rolls epoch 0 -> 1 with a Jupiter snapshot
//   -> a firm quote from the server's /api/quote -> fill signed by the wallet
//   -> two short positions -> the keeper exercises the in-the-money one for the pool and settles it,
//      and collects the other after the window -> the indexer lists them.
// Run after scripts/localnet.sh (fresh state) and with the server pointed at 127.0.0.1:8899 (QUOTE_AUTH=off).
import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  conn, PROGRAM, T22, TOKEN, ATA, LOADER, USDC, MINTS, NVDAX, U, admin, quoter, operator, alice, bob,
  configPda, poolPda, marketPda, posPda, epochPda, ata, poolUsdc, poolTok, w, r, u64, i64, u16, ix,
  send, now, sleep, data, bal, check, quoteIxs, positionKeys,
} from './lib.mjs';

const API = process.env.API_URL || 'http://127.0.0.1:8790';
const ED25519 = new PublicKey('Ed25519SigVerify111111111111111111111111111');
const get = async (p) => { const res = await fetch(API + p); const j = await res.json(); if (!res.ok) throw new Error(`${p}: ${res.status} ${j.error}`); return j; };
const post = async (p, body) => {
  const res = await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  if (!res.ok) throw new Error(`${p}: ${res.status} ${j.error}`);
  return j;
};
async function waitFor(what, fn, timeoutS) {
  const until = Date.now() + timeoutS * 1000;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timeout waiting for ${what}`);
    await sleep(5000);
  }
}
const stamp = () => new Date().toISOString().slice(11, 19);

async function main() {
  const t0 = await now();
  const [programData] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER);

  console.log(stamp(), '1. setup: init_config (epoch 0 ends in 30 s), 3 markets, junior 200 USDC, shortest tenor the program allows');
  await send([ix([w(admin.publicKey, true), w(configPda), w(poolPda), r(USDC), w(poolUsdc), r(TOKEN), r(ATA), r(SystemProgram.programId), r(programData)],
    Buffer.concat([Buffer.from([0]), quoter.publicKey.toBuffer(), operator.publicKey.toBuffer(), u16(500), i64(t0 + 30)]))], admin);
  for (const m of MINTS) {
    await send([ix([w(admin.publicKey, true), w(configPda), w(marketPda(m)), r(m), r(poolPda), w(poolTok(m)), r(T22), r(ATA), r(SystemProgram.programId)],
      Buffer.concat([Buffer.from([2, 1]), u64(1_000_000n), u64(10_000_000n)]))], admin);
  }
  await send([ix([w(admin.publicKey, true), r(configPda), w(poolPda), w(ata(admin.publicKey, USDC, TOKEN)), w(poolUsdc), r(USDC), r(TOKEN)],
    Buffer.concat([Buffer.from([14]), u64(200n * U)]))], admin);
  // program bounds: window 1800..7200 s, min tenor >= 300 s; close cutoff 60 s
  await send([ix([w(admin.publicKey, true), w(configPda)], Buffer.concat([Buffer.from([1]), admin.publicKey.toBuffer(), quoter.publicKey.toBuffer(), operator.publicKey.toBuffer(),
    u16(500), u16(6000), u16(500), u16(1000), u16(5), u64(100n * U), u64(1000n * U), u64(100n * U), u64(200n * U),
    i64(1800), i64(300), i64(60), i64(86400)]))], admin);

  console.log(stamp(), '2. the keeper rolls epoch 0 -> 1 (it waits 5 min after the epoch end)');
  await waitFor('keeper roll', async () => (await data(poolPda)).readUInt32LE(4) === 1, 600);
  const pool = await data(poolPda);
  check(pool.readBigUInt64LE(40) === 200n * U, 'junior NAV 200 after the roll');
  check(pool.readBigUInt64LE(48) === 200n * U, 'nav_start 200: the desk can quote');
  const rec = await data(epochPda(0));
  const onchainHash = Buffer.from(rec.subarray(152, 184)).toString('hex');
  // /api/epochs is cached for 60 s on the server, so the record can take a minute to appear
  const snap = await waitFor('roll snapshot', async () => {
    const res = await fetch(`${API}/api/epochs/0/snapshot`);
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    console.log(`  snapshot: ${res.status} ${await res.text()}`);
    return null;
  }, 120);
  check(crypto.createHash('sha256').update(snap).digest('hex') === onchainHash, 'served roll snapshot hashes to the on-chain prices_hash');
  const nextEnd = Number(pool.readBigInt64LE(16));
  console.log(`  epoch 1 ends ${new Date(nextEnd * 1000).toISOString()}`);

  console.log(stamp(), '3. firm quote from the server, fill signed by alice');
  const chain = await waitFor('quotable chain', async () => {
    try { const c = await get('/api/chain?market=NVDAx&size=0.05'); return c.quotable && c.rows.some((x) => x.call.sell.ok) ? c : null; } catch (e) { console.log('  ', e.message); return null; }
  }, 120);
  const row = chain.rows.filter((x) => x.call.sell.ok && x.strike > chain.sharePrice).at(0) ?? chain.rows.find((x) => x.call.sell.ok);
  const q = await post('/api/quote', { wallet: alice.publicKey.toBase58(), market: 'NVDAx', action: 'sell_call', strike: row.strike, expiry: chain.expiry, size: 0.05 });
  const msg = Buffer.from(q.quote, 'base64');
  check(msg.length === 190, 'quote is 190 bytes');
  check(new PublicKey(msg.subarray(98, 130)).equals(alice.publicKey) && msg[65] === 0 && msg.readUInt32LE(130) === 1, 'quote names alice, sell_call, epoch 1');
  const qid = msg.subarray(142, 158);
  check(posPda(qid).toBase58() === q.position, 'server position = PDA of the quote id');
  check(nacl.sign.detached.verify(msg, Buffer.from(q.signature, 'base64'), quoter.publicKey.toBytes()), 'quote signature verifies against the quoter key');
  const ed = new TransactionInstruction({ programId: ED25519, keys: [], data: Buffer.from(q.ed25519IxData, 'base64') });
  const position = new PublicKey(q.position);
  const fill = ix([
    w(alice.publicKey, true), r(configPda), w(marketPda(NVDAX)), r(NVDAX), r(USDC), w(position),
    w(ata(position, NVDAX, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(NVDAX)),
    w(ata(alice.publicKey, NVDAX, T22)), w(ata(alice.publicKey, USDC, TOKEN)), r(T22), r(TOKEN), r(ATA), r(SystemProgram.programId),
    r(new PublicKey('Sysvar1nstructions1111111111111111111111111')),
  ], [4]);
  check(q.vaults.positionTokenVault === ata(position, NVDAX, T22).toBase58() && q.vaults.poolUsdcVault === poolUsdc.toBase58(), 'server vault addresses match the derivation');
  const usdc0 = await bal(ata(alice.publicKey, USDC, TOKEN));
  await send([ed, fill], alice);
  const pd = await data(position);
  check(pd && pd[5] === 0, 'position open on chain');
  check(pd.readBigUInt64LE(184) === BigInt(q.premiumRaw), `premium on chain = quoted ${q.premium} USDC`);
  check((await bal(ata(alice.publicKey, USDC, TOKEN))) - usdc0 === BigInt(Math.round(q.receive * 1e6)), `alice received ${q.receive} USDC (premium minus 5%)`);
  let replay = false;
  try { await send([ed, fill], alice); } catch { replay = true; }
  check(replay, 'the same quote cannot fill twice');

  console.log(stamp(), '4. two short positions for the keeper: alice sells an in-the-money call, bob sells an out-of-the-money put');
  const expiry = (await now()) + 330;
  const itmCall = await quoteIxs({ mint: NVDAX, action: 0, strike: 100n * U, size: 5_000_000n, premium: 400_000n, expiry, wallet: alice.publicKey });
  await send(itmCall.ixs, alice);
  const otmPut = await quoteIxs({ mint: NVDAX, action: 1, strike: 100n * U, size: 5_000_000n, premium: 100_000n, expiry, wallet: bob.publicKey });
  await send(otmPut.ixs, bob);
  const aliceUsdc = await bal(ata(alice.publicKey, USDC, TOKEN));
  const bobUsdc = await bal(ata(bob.publicKey, USDC, TOKEN));
  const strikeUsdc = (await data(itmCall.position)).readBigUInt64LE(168);
  const putLocked = (await data(otmPut.position)).readBigUInt64LE(200);
  console.log(`  expiry in ${expiry - (await now())} s; the keeper exercises the call and settles it, then collects the put after the 30 min window`);

  await waitFor('keeper exercise + settle', async () => (await positionKeys(itmCall.position)).state === 2, 900);
  check((await bal(ata(alice.publicKey, USDC, TOKEN))) - aliceUsdc === strikeUsdc, `alice got the strike ${Number(strikeUsdc) / 1e6} USDC for her NVDAx`);

  console.log(stamp(), '5. indexer and API');
  const mine = await waitFor('indexer positions', async () => {
    const p = await get(`/api/positions/${alice.publicKey.toBase58()}`);
    const list = p.positions ?? p;
    return Array.isArray(list) && list.length >= 2 ? list : null;
  }, 120);
  check(mine.some((x) => (x.position ?? x.address) === q.position), '/api/positions lists the server-quoted position');
  const receipts = await waitFor('receipts', async () => {
    const x = await get('/api/receipts');
    const list = x.receipts ?? x;
    return Array.isArray(list) && list.some((y) => JSON.stringify(y).includes(itmCall.position.toBase58())) ? list : null;
  }, 180);
  check(receipts.length >= 1, `/api/receipts lists the settled call`);
  const desk = await get('/api/desk');
  console.log('  keeper log:', JSON.stringify(desk.keeperLog ?? desk.keeper?.log ?? '').slice(0, 300));
  console.log(stamp(), '6. the keeper collects the put after the 30 min window');
  await waitFor('keeper collect', async () => (await positionKeys(otmPut.position)).state === 3, 2400);
  check((await bal(ata(bob.publicKey, USDC, TOKEN))) - bobUsdc === putLocked, `bob got his ${Number(putLocked) / 1e6} USDC back`);
  const after = await waitFor('receipt of the collected put', async () => {
    const x = await get('/api/receipts');
    const list = x.receipts ?? x;
    return Array.isArray(list) && list.some((y) => JSON.stringify(y).includes(otmPut.position.toBase58())) ? list : null;
  }, 180);
  check(after.length >= 2, `/api/receipts lists the call and the put (${after.length})`);
  console.log(stamp(), 'KEEPER E2E OK');
}

main().catch((e) => { console.error(stamp(), e); process.exit(1); });
