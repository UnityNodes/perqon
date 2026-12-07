// Runs the SITE's own transaction code (web/src/lib/tx.js: quoteTradeInstructions, sendInstructions, compile) against
// a live desk and cluster, signing with a test key instead of a wallet. The other e2e scripts build their transactions
// with their own helpers, so this is the only check that what the browser sends is accepted by the program.
//
//   API_URL=http://127.0.0.1:8793 RPC_URL=https://api.devnet.solana.com TOKENS_FILE=tokens.devnet.json \
//   KEYS_DIR=<devnet keys> node devnet-web-builders.mjs
//
// Devnet only (test tokens, test key). It opens one small covered call for alice and closes it again, makes a pool deposit,
// and with EXERCISE=1 also buys an in-the-money put (quote signed with the devnet quoter key), waits for expiry and
// exercises and settles it with the site's exerciseIx and settleIx (about 6 minutes).
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import nacl from 'tweetnacl';
import { PublicKey } from '@solana/web3.js';
import crypto from 'node:crypto';
import { conn, alice, quoter, USDC, NVDAX, TOKEN, T22, ata, now, sleep } from './lib.mjs';

const API = process.env.API_URL || 'http://127.0.0.1:8793';
const RPC_URL = process.env.RPC_URL || 'https://api.devnet.solana.com';
if (!/devnet/.test(RPC_URL)) throw new Error('RPC_URL is not a devnet endpoint');
const WEB = path.resolve(import.meta.dirname, '../../web');

// the site reads its settings from VITE_ variables at build time; set them before its modules load
process.env.VITE_NETWORK = 'devnet';
process.env.VITE_CHAIN = 'solana:devnet';
process.env.VITE_RPC_URL = RPC_URL;
process.env.VITE_API_URL = API;
process.env.VITE_USDC_MINT = USDC.toBase58();

const { createServer } = await import(pathToFileURL(path.join(WEB, 'node_modules/vite/dist/node/index.js')).href);
const vite = await createServer({ root: WEB, configFile: false, envDir: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const tx = await vite.ssrLoadModule('/src/lib/tx.js');

let failed = 0;
const check = (ok, what) => { console.log(ok ? '  ok  ' : '  FAIL', what); if (!ok) failed++; };
const get = async (p) => (await fetch(`${API}${p}`)).json();
const post = async (p, body) => {
  const res = await fetch(`${API}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  if (!res.ok) throw new Error(`${p}: ${res.status} ${JSON.stringify(j)}`);
  return j;
};
const b64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// what a wallet does with signTransaction: sign the message of a one-signer transaction, put the signature in slot 0
const sign = async (wire) => {
  if (wire[0] !== 1) throw new Error(`expected one required signature, the transaction asks for ${wire[0]}`);
  const out = Uint8Array.from(wire);
  out.set(nacl.sign.detached(out.subarray(65), alice.secretKey), 1);
  return out;
};

const user = alice.publicKey.toBase58();
const balOf = async (a) => { try { return BigInt((await conn.getTokenAccountBalance(a, 'confirmed')).value.amount); } catch { return 0n; } };
const usdcAta = ata(alice.publicKey, USDC, TOKEN);
const nvdaAta = ata(alice.publicKey, NVDAX, T22);

async function trade(body, kind) {
  const resp = await post('/api/quote', { ...body, wallet: user });
  const quoteBytes = b64(resp.quote);
  const signature = b64(resp.signature);
  check(quoteBytes.length === tx.QUOTE_SIZE, `quote is ${tx.QUOTE_SIZE} bytes`);
  const steps = [];
  const { instructions, vitaIndex } = await tx.quoteTradeInstructions({ user, quoteBytes, signature, quoter: resp.quoterPubkey, kind });
  console.log(`  site built ${instructions.length} instructions (vita at ${vitaIndex})`);
  const sig = await tx.sendInstructions({
    payer: user, instructions, sign, layout: { vitaIndex, edIndex: vitaIndex - 1 }, onStep: (s) => steps.push(s),
  });
  check(steps.join(',').startsWith('check,wallet,sending'), `steps: ${steps.join(' > ')}`);
  const st = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
  console.log(`  ${sig}\n  CU used ${st?.meta?.computeUnitsConsumed}, fee ${st?.meta?.fee} lamports`);
  check(st && !st.meta.err, 'transaction confirmed without error');
  return { resp, sig };
}

const chainMod = await vite.ssrLoadModule('/src/lib/chain.js');
const ONLY = process.env.ONLY || ''; // 'exercise' or 'collect' skips steps 1 to 3 (fewer RPC calls on the public devnet endpoint)
const ONLY_EXERCISE = ONLY === 'exercise';
try {
  if (!ONLY) {
  console.log('1. fill: sell a covered call, built by the site');
  const chain = await get('/api/chain?market=NVDAx&size=0.05');
  const row = chain.rows.filter((x) => x.call.sell.ok && x.strike > chain.sharePrice).at(0) ?? chain.rows.find((x) => x.call.sell.ok);
  if (!chain.quotable || !row) throw new Error('the desk has no quotable sell_call right now');
  const usdc0 = await balOf(usdcAta), nvda0 = await balOf(nvdaAta);
  const { resp } = await trade({ market: 'NVDAx', action: 'sell_call', strike: row.strike, expiry: chain.expiry, size: 0.05 }, 'fill');
  const pos = await conn.getAccountInfo(new PublicKey(resp.position), 'confirmed');
  check(!!pos && pos.data[5] === 0, 'position account is open on chain');
  check((await balOf(usdcAta)) - usdc0 === BigInt(Math.round(resp.receive * 1e6)), `alice received ${resp.receive} USDC`);
  check(nvda0 - (await balOf(nvdaAta)) === 5_000_000n, 'alice locked 0.05 NVDAx as collateral');

  console.log('2. close: buy the call back at the desk, built by the site');
  const closeQuote = await trade({ market: 'NVDAx', action: 'close', position: resp.position }, 'close');
  const after = await conn.getAccountInfo(new PublicKey(resp.position), 'confirmed');
  check(!after || after.data[5] !== 0, 'position is no longer open');
  check((await balOf(nvdaAta)) === nvda0, 'the collateral came back to alice');
  void closeQuote;

  console.log('3. pool deposit: 10 USDC into the senior tranche, built by the site');
  const core = await chainMod.loadCore({ fresh: true });
  const member0 = await chainMod.loadMember(user);
  const epochRecord = await tx.epochRecordFor(member0, core.pool);
  const amount = 10_000_000n;
  const before = await balOf(usdcAta);
  const dep = await tx.poolDepositIx({ owner: user, amount, epochRecord });
  const depSig = await tx.sendInstructions({ payer: user, instructions: [dep], sign, layout: { vitaIndex: 0 } });
  console.log(`  ${depSig}`);
  check(before - (await balOf(usdcAta)) === amount, 'alice paid 10 USDC into the pool vault');
  const member1 = await chainMod.loadMember(user);
  check(!!member1, 'member account exists');
  console.log('  member:', JSON.stringify(member1, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));  }
  if (process.env.EXERCISE === '1' || ONLY_EXERCISE) {
    console.log('4. exercise: alice buys an in-the-money put, waits for expiry, exercises and settles it with the site builders');
    const core = await chainMod.loadCore({ fresh: true });
    const cfg = core.config;
    const t0 = await now();
    const expiry = t0 + Number(cfg.minTenorS) + 30;
    const quoteId = crypto.randomBytes(16);
    const strike = 300_000_000n; // 300 USDC per token, far above the share price
    const size = 5_000_000n; // 0.05 token
    const quoteBytes = tx.encodeQuote({ mint: NVDAX.toBase58(), action: tx.ACTION.UserBuysPut, strikePerToken: strike, sizeRaw: size, expiryTs: expiry, premium: 500_000n, wallet: user, epoch: core.pool.epoch, validUntil: t0 + 120, quoteId });
    const signature = nacl.sign.detached(quoteBytes, quoter.secretKey);
    const { instructions, vitaIndex } = await tx.quoteTradeInstructions({ user, quoteBytes, signature, quoter: quoter.publicKey.toBase58(), kind: 'fill' });
    const u0 = await balOf(usdcAta), n0 = await balOf(nvdaAta);
    await tx.sendInstructions({ payer: user, instructions, sign, layout: { vitaIndex, edIndex: vitaIndex - 1 } });
    const posAddr = (await tx.pdas.position(quoteId)).address;
    let pos = await chainMod.loadPosition(posAddr);
    check(pos && pos.state === 0 && pos.user === user, `put position open, user holds it (${pos?.stateName})`);
    check(u0 - (await balOf(usdcAta)) === 500_000n, 'alice paid the 0.5 USDC premium');
    const wait = expiry - (await now()) + 3;
    console.log(`  waiting ${wait} s for expiry`);
    await sleep(Math.max(0, wait) * 1000);
    while ((await now()) <= expiry) await sleep(2000);
    const exIx = await tx.exerciseIx({ signer: user, position: pos });
    await tx.sendInstructions({ payer: user, instructions: [exIx], sign, layout: { vitaIndex: 0 } });
    pos = await chainMod.loadPosition(posAddr);
    check(pos.state === 1 || pos.state === 2, `exercised (${pos.stateName})`);
    if (pos.state === 1) {
      const stIx = await tx.settleIx({ caller: user, position: pos });
      try {
        await tx.sendInstructions({ payer: user, instructions: [stIx], sign, layout: { vitaIndex: 0 } });
      } catch (e) {
        // the desk's keeper settles exercised positions too and may get there first
        pos = await chainMod.loadPosition(posAddr);
        if (pos.state !== 2) throw e;
      }
      pos = await chainMod.loadPosition(posAddr);
    }
    check(pos.state === 2, `settled (${pos.stateName})`);
    check((await balOf(usdcAta)) - u0 === 15_000_000n - 500_000n, 'alice got the 15 USDC strike for 0.05 token (minus the premium paid)');
    check(n0 - (await balOf(nvdaAta)) === size, 'alice delivered 0.05 NVDAx');
  }
  if (process.env.COLLECT) {
    console.log('5. collect: an option that expired unexercised, returned to the pool with the site builder');
    const address = process.env.COLLECT;
    const core = await chainMod.loadCore({ fresh: true });
    let pos = await chainMod.loadPosition(address);
    const windowEnd = Number(pos.expiryTs) + Number(core.config.exerciseWindowS);
    check(pos.state === 0, `position is still open (${pos.stateName})`);
    check((await now()) > windowEnd, 'the exercise window is over');
    const ix = await tx.collectIx({ caller: user, position: pos });
    await tx.sendInstructions({ payer: user, instructions: [ix], sign, layout: { vitaIndex: 0 } });
    pos = await chainMod.loadPosition(address);
    check(pos.state === 3, `collected (${pos.stateName})`);
  }
} catch (e) {
  failed++;
  console.log('  FAIL', e.message || e, e.logs ? `\n${e.logs.join('\n')}` : '');
}
await vite.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nWEB BUILDERS E2E OK');
process.exit(failed ? 1 : 0);
