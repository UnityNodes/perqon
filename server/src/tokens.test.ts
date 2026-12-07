// TOKENS_FILE: the devnet token set. parseTokens/applyTokens are pure; the last test loads config.ts in a child
// process with TOKENS_FILE set, because config.ts reads the file once at import.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTokens, applyTokens } from './tokens.ts';
import { b58encode } from './keys.ts';
import { SERVER_ROOT, MARKETS, NETWORK, USDC_MINT, MAINNET_USDC_MINT } from './config.ts';

const key = (n: number) => b58encode(new Uint8Array(32).fill(n));
const SYMBOLS = ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx', 'MSFTx'];
const good = () => ({ network: 'devnet', usdc: key(1), markets: { NVDAx: key(2), AAPLx: key(3), TSLAx: key(4), SPYx: key(5), QQQx: key(6) } });
const parse = (v: unknown) => parseTokens(typeof v === 'string' ? v : JSON.stringify(v), 'tokens.json', SYMBOLS);

test('a well-formed tokens file parses', () => {
  const t = parse(good());
  assert.equal(t.network, 'devnet');
  assert.equal(t.usdc, key(1));
  assert.deepEqual(Object.keys(t.markets), ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx']);
  assert.equal(t.markets.SPYx, key(5));
});

test('usdc is optional: without it the mainnet USDC mint stays', () => {
  const { usdc: _u, ...rest } = good();
  assert.equal(parse(rest).usdc, null);
});

test('every malformed shape throws with the file name and the reason', () => {
  const bad: [string, unknown, RegExp][] = [
    ['not JSON', '{nope', /tokens\.json.*not valid JSON/],
    ['array root', [], /must be a JSON object/],
    ['null root', 'null', /must be a JSON object/],
    ['no network', { ...good(), network: undefined }, /network must be "devnet" or "mainnet"/],
    ['unknown network', { ...good(), network: 'testnet' }, /network must be "devnet" or "mainnet"/],
    ['usdc not a key', { ...good(), usdc: 'hello' }, /usdc is not a Solana address/],
    ['usdc a number', { ...good(), usdc: 5 }, /usdc is not a Solana address/],
    ['no markets', { network: 'devnet', usdc: key(1) }, /markets must be an object/],
    ['markets array', { ...good(), markets: [key(2)] }, /markets must be an object/],
    ['empty markets', { ...good(), markets: {} }, /markets is empty/],
    ['unknown symbol', { ...good(), markets: { NVDA: key(2) } }, /unknown market "NVDA"/],
    ['market mint not a key', { ...good(), markets: { NVDAx: 'abc' } }, /markets\.NVDAx is not a Solana address/],
    ['duplicate mint', { ...good(), markets: { NVDAx: key(2), AAPLx: key(2) } }, /same mint/],
    ['market mint equals usdc', { ...good(), markets: { NVDAx: key(1) } }, /same mint/],
  ];
  for (const [name, v, re] of bad) assert.throws(() => parse(v), re, name);
});

test('applyTokens overrides mints, keeps the mainnet mint as priceMint and drops markets the file does not list', () => {
  const defs = [
    { symbol: 'NVDAx', mint: 'mainnet-nvda', priceMint: 'mainnet-nvda' },
    { symbol: 'AAPLx', mint: 'mainnet-aapl', priceMint: 'mainnet-aapl' },
    { symbol: 'MSFTx', mint: 'mainnet-msft', priceMint: 'mainnet-msft' },
  ];
  const out = applyTokens(defs, { network: 'devnet', usdc: null, markets: { NVDAx: key(2), AAPLx: key(3) } });
  assert.deepEqual(out.map((d) => d.symbol), ['NVDAx', 'AAPLx']);
  assert.equal(out[0].mint, key(2));
  assert.equal(out[0].priceMint, 'mainnet-nvda');
  assert.equal(defs[0].mint, 'mainnet-nvda', 'the input list is not mutated');
});

test('config.ts with no TOKENS_FILE: mainnet, real mints, priceMint equals mint', () => {
  assert.equal(NETWORK, 'mainnet');
  assert.equal(USDC_MINT, MAINNET_USDC_MINT);
  assert.equal(MARKETS.length, 9);
  for (const m of MARKETS) assert.equal(m.priceMint, m.mint);
});

// Runs `code` in a fresh process (so config.ts imports under TOKENS_FILE) and returns its JSON output.
function child(code: string, env: Record<string, string>) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    cwd: SERVER_ROOT, env: { ...process.env, ...env }, encoding: 'utf8',
  });
  return r;
}

test('config.ts with TOKENS_FILE: NETWORK, USDC_MINT, market mints and priceMint; Jupiter is asked for the mainnet mint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vita-tokens-'));
  try {
    const file = join(dir, 'tokens.json');
    writeFileSync(file, JSON.stringify(good()));
    const code = `
      import { NETWORK, USDC_MINT, MAINNET_USDC_MINT, MARKETS } from './src/config.ts';
      import { fetchJupiterPrices } from './src/jupiter.ts';
      const nvda = MARKETS.find((m) => m.symbol === 'NVDAx');
      let asked = '';
      globalThis.fetch = async (u) => { asked = String(u); return new Response(JSON.stringify({ [nvda.priceMint]: { usdPrice: 123.4 } })); };
      const out = await fetchJupiterPrices([nvda.mint]);
      console.log(JSON.stringify({ NETWORK, USDC_MINT, MAINNET_USDC_MINT, symbols: MARKETS.map((m) => m.symbol), nvda, asked, out: out.data, raw: out.raw }));
    `;
    const r = child(code, { TOKENS_FILE: file });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
    assert.equal(o.NETWORK, 'devnet');
    assert.equal(o.USDC_MINT, key(1));
    assert.equal(o.MAINNET_USDC_MINT, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    assert.deepEqual(o.symbols, ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx']);
    assert.equal(o.nvda.mint, key(2));
    assert.equal(o.nvda.priceMint, 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh');
    assert.ok(o.asked.endsWith('?ids=Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'), o.asked);
    assert.deepEqual(o.out, { [key(2)]: { usdPrice: 123.4 } }, 'answer is keyed by the chain mint');
    assert.equal(o.raw, JSON.stringify({ Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: { usdPrice: 123.4 } }), 'raw body is Jupiter\'s, untouched');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config.ts with a broken TOKENS_FILE refuses to start with a clear message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vita-tokens-'));
  try {
    const file = join(dir, 'tokens.json');
    writeFileSync(file, JSON.stringify({ ...good(), network: 'moon' }));
    const bad = child(`import './src/config.ts';`, { TOKENS_FILE: file });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /TOKENS_FILE.*tokens\.json.*network must be "devnet" or "mainnet"/);
    const missing = child(`import './src/config.ts';`, { TOKENS_FILE: join(dir, 'nope.json') });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /TOKENS_FILE.*cannot read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('on devnet Spot and Cash (Jupiter, mainnet tokens only) are off with a reason, and no request leaves the desk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vita-tokens-'));
  try {
    const file = join(dir, 'tokens.json');
    writeFileSync(file, JSON.stringify(good()));
    const code = `
      import { spotOrder, spotExecute, lendTokens, lendPosition, lendBuild, swapEnabled } from './src/jupiter.ts';
      let calls = 0;
      globalThis.fetch = async () => { calls++; return new Response('{}'); };
      const W = '${key(40)}';
      const st = async (f) => { try { await f(); return 'no error'; } catch (e) { return e.status + ' ' + e.message; } };
      console.log(JSON.stringify({
        swapEnabled: swapEnabled(),
        spotOrder: await st(() => spotOrder({ inputMint: 'x', outputMint: 'y', amount: '1' })),
        spotExecute: await st(() => spotExecute({ signedTransaction: 'a', requestId: 'b' })),
        lendTokens: await st(() => lendTokens()),
        lendPosition: await st(() => lendPosition(W)),
        lendBuild: await st(() => lendBuild('deposit', { signer: W, amount: '1000000' })),
        callsMade: calls,
      }));
    `;
    const r = child(code, { TOKENS_FILE: file });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
    assert.equal(o.swapEnabled, false);
    for (const f of ['spotOrder', 'spotExecute', 'lendTokens', 'lendPosition', 'lendBuild']) {
      assert.match(o[f], /^503 .*is mainnet-only: this desk runs on devnet/, f);
    }
    assert.equal(o.callsMade, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
