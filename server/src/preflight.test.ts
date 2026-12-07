// The mainnet readiness rules on hand-built facts. No network, no keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, exitCode, MAINNET_GENESIS, OPERATOR_MIN_LAMPORTS, type Facts } from './preflight-checks.ts';
import type { ConfigAcct, MarketAcct, PoolAcct } from './program.ts';

const A = (n: number) => String.fromCharCode(65 + n).repeat(44);
const config = { deskPaused: 0, feeBps: 500, marketCount: 5, admin: A(0), quoter: A(1), operator: A(2) } as ConfigAcct;
const market = { enabled: 1 } as MarketAcct;
const pool = { juniorNav: 200_000_000n, seniorNav: 0n, pendingUsdc: 0n, juniorPending: 0n, epoch: 1, epochEndTs: 2_000_000_000n } as PoolAcct;
const SYMBOLS = ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx'];

const ready: Facts = {
  genesisHash: MAINNET_GENESIS, rpcPublic: false,
  program: { hasData: true, upgradeAuthority: A(0) },
  config, pool, markets: SYMBOLS.map((symbol) => ({ symbol, acct: market })),
  sbpfV3Enabled: true, quoter: A(1), operator: A(2), operatorLamports: OPERATOR_MIN_LAMPORTS,
  corsOrigins: 1, quoteAuth: 'required', jupiterKeyed: true, builderConfigured: true, phoenixGated: false, now: 1_900_000_000,
};
const levels = (f: Facts) => evaluate(f).map((c) => c.level);

test('a fully set up desk has no todo, warning or failure', () => {
  assert.deepEqual(levels(ready).filter((l) => l !== 'ok'), []);
  assert.equal(exitCode(evaluate(ready)), 0);
});

test('nothing deployed yet: the owner is told to deploy, nothing else is reported as broken', () => {
  const c = evaluate({ ...ready, program: null, config: null, pool: null, markets: SYMBOLS.map((symbol) => ({ symbol, acct: null })), operatorLamports: 0 });
  assert.ok(c.some((x) => x.level === 'todo' && /program deployed/.test(x.what)));
  assert.ok(c.some((x) => x.level === 'todo' && /init_config/.test(x.what)));
  assert.equal(exitCode(c), 0);
});

test('a server key that differs from the on-chain one fails: every fill or keeper transaction would be rejected', () => {
  const q = evaluate({ ...ready, quoter: A(9) });
  assert.ok(q.some((x) => x.level === 'fail' && /quoter/.test(x.what)));
  const o = evaluate({ ...ready, operator: A(9) });
  assert.ok(o.some((x) => x.level === 'fail' && /operator/.test(x.what)));
  assert.equal(exitCode(q), 1);
});

test('missing keys fail once the config exists', () => {
  assert.ok(evaluate({ ...ready, quoter: null }).some((x) => x.level === 'fail' && /QUOTER/.test(x.what)));
  assert.ok(evaluate({ ...ready, operator: null }).some((x) => x.level === 'fail' && /OPERATOR/.test(x.what)));
});

test('QUOTE_AUTH=off and a paused desk fail', () => {
  assert.equal(exitCode(evaluate({ ...ready, quoteAuth: 'off' })), 1);
  assert.equal(exitCode(evaluate({ ...ready, config: { ...config, deskPaused: 1 } })), 1);
});

test('empty junior tranche and epoch 0 are steps for the owner', () => {
  const empty = evaluate({ ...ready, pool: { ...pool, juniorNav: 0n } });
  assert.ok(empty.some((x) => x.level === 'todo' && /junior deposit/.test(x.what)));
  const first = evaluate({ ...ready, pool: { ...pool, epoch: 0 } });
  assert.ok(first.some((x) => x.level === 'todo' && /first roll/.test(x.what)));
});

test('an overdue roll warns; a missing market is a todo', () => {
  assert.ok(evaluate({ ...ready, now: 2_000_000_000 + 7200 }).some((x) => x.level === 'warn' && /overdue/.test(x.what)));
  const m = evaluate({ ...ready, markets: SYMBOLS.map((symbol, i) => ({ symbol, acct: i === 3 ? null : market })) });
  assert.ok(m.some((x) => x.level === 'todo' && /SPYx/.test(x.detail ?? '')));
});

test('public RPC, low operator balance, missing CORS and builder code are listed, none of them fail', () => {
  const c = evaluate({ ...ready, rpcPublic: true, operatorLamports: 1_000, corsOrigins: 0, builderConfigured: false, jupiterKeyed: false, phoenixGated: true });
  for (const re of [/private RPC/, /operator has SOL/, /CORS/, /builder code/, /JUPITER/, /invite-only/]) assert.ok(c.some((x) => re.test(x.what)), String(re));
  assert.equal(exitCode(c), 0);
});

test('a cluster other than mainnet-beta is flagged; an unreachable RPC fails', () => {
  assert.ok(evaluate({ ...ready, genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }).some((x) => x.level === 'warn' && /not mainnet/.test(x.what)));
  assert.equal(exitCode(evaluate({ ...ready, genesisHash: null })), 1);
});

test('before the first deploy: a cluster without the SBPF v3 feature fails, one with it is ok, unknown says nothing',
  () => {
    const fresh = { ...ready, program: null, config: null, pool: null, markets: SYMBOLS.map((symbol) => ({ symbol, acct: null })), operatorLamports: 0 } as Facts;
    const off = evaluate({ ...fresh, sbpfV3Enabled: false });
    assert.ok(off.some((x) => x.level === 'fail' && /SBPF v3/.test(x.what)));
    assert.equal(exitCode(off), 1);
    assert.ok(evaluate({ ...fresh, sbpfV3Enabled: true }).some((x) => x.level === 'ok' && /SBPF v3/.test(x.what)));
    assert.ok(!evaluate({ ...fresh, sbpfV3Enabled: null }).some((x) => /SBPF/.test(x.what)));
    assert.ok(!evaluate({ ...ready, sbpfV3Enabled: false }).some((x) => /SBPF/.test(x.what)), 'already deployed: the rule no longer matters');
  });
