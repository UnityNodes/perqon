// Quote sign-in on a running desk with QUOTE_AUTH=required (the production default), against a local validator:
//   no sign-in, someone else's signature, an expired session and a session for another wallet are refused (401);
//   the wallet's own signature gets a firm quote. Sends no transaction: a quote is only a signed offer until filled.
// Start a second desk first (not the one QUOTE_AUTH=off e2e uses), e.g.
//   PORT=8792 QUOTE_AUTH=required KEEPER_DISABLED=1 INDEXER_DISABLED=1 DATA_DIR=<empty dir> SOLANA_RPC_URL=http://127.0.0.1:8899 \
//   QUOTER_SECRET_KEY=<keys/quoter.json> npm start   (in server/), then API_URL=http://127.0.0.1:8792 node localnet-auth.mjs
import nacl from 'tweetnacl';
import { PROGRAM, alice, bob, check } from './lib.mjs';

const API = process.env.API_URL || 'http://127.0.0.1:8792';
const call = async (path, body) => {
  const res = await fetch(API + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
// byte for byte the text of server/src/session.ts and web/src/lib/api.js (web/test/server-crosscheck.test.js pins those two)
const text = (wallet, expires) => ['Perqon: sign in to request quotes', 'No transaction, no fee.', '', `Wallet: ${wallet}`, `Program: ${PROGRAM.toBase58()}`, `Valid until: ${new Date(expires * 1000).toISOString()}`].join('\n');
const sign = (kp, wallet, expires) => Buffer.from(nacl.sign.detached(Buffer.from(text(wallet, expires)), kp.secretKey)).toString('base64');

const cfg = (await call('/api/config')).json;
check(cfg.quoteAuth === 'required', 'desk runs with QUOTE_AUTH=required');

let chain;
for (let i = 0; i < 60 && !chain; i++) {
  const c = (await call('/api/chain?market=NVDAx&size=0.05')).json;
  if (c.quotable && c.rows?.some((x) => x.call.sell.ok)) chain = c;
  else await new Promise((r) => setTimeout(r, 2000));
}
check(!!chain, 'the desk quotes NVDAx (chain state loaded)');
const row = chain.rows.find((x) => x.call.sell.ok);
const A = alice.publicKey.toBase58();
const quote = { wallet: A, market: 'NVDAx', action: 'sell_call', strike: row.strike, expiry: chain.expiry, size: 0.05 };
const now = Math.floor(Date.now() / 1000);
const exp = now + 3600;

let r = await call('/api/quote', quote);
check(r.status === 401, `no sign-in is refused (401: ${r.json.error})`);
r = await call('/api/quote', { ...quote, auth: { expires: exp, signature: sign(bob, A, exp) } });
check(r.status === 401, 'another wallet\'s signature over alice\'s text is refused');
r = await call('/api/quote', { ...quote, auth: { expires: now - 10, signature: sign(alice, A, now - 10) } });
check(r.status === 401, 'an expired session is refused');
r = await call('/api/quote', { ...quote, wallet: bob.publicKey.toBase58(), auth: { expires: exp, signature: sign(alice, A, exp) } });
check(r.status === 401, 'alice\'s session cannot be used for bob\'s wallet');
r = await call('/api/quote', { ...quote, auth: { expires: exp, signature: sign(alice, A, exp) } });
check(r.status === 200 && Buffer.from(r.json.quote, 'base64').length === 190, `alice's own signature gets a 190-byte firm quote (${r.status} ${r.json.error ?? ''})`);
console.log('quote sign-in checks passed');
