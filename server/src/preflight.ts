// Read-only mainnet readiness check: `npm run preflight` (reads server/.env like the server does).
// It sends nothing, signs nothing and prints no key: the two secret keys are only turned into addresses to compare with
// the on-chain config. Every line is ok / todo (a step only you can do) / warn / fail; exit code 1 when something fails.
import './env.ts';
import {
  RPC_URL, RPC_IS_PUBLIC, PROGRAM_ID, MARKETS, QUOTE_AUTH, CORS_ORIGINS, PHOENIX_API, PHOENIX_BUILDER_AUTHORITY,
  PHOENIX_FEE_COLLECTOR_TRADER, JUPITER_API_KEY,
} from './config.ts';
import { rpcCall, getMultipleAccounts } from './rpc.ts';
import { parseSecretKey } from './keys.ts';
import {
  findConfig, findPool, findMarket as findMarketPda, findProgramData, decodeConfig, decodePool, decodeMarket, BPF_UPGRADEABLE_LOADER,
} from './program.ts';
import { b58encode } from './keys.ts';
import { evaluate, exitCode, type Facts } from './preflight-checks.ts';

async function keyAddress(name: string): Promise<string | null> {
  const raw = process.env[name];
  if (!raw) return null;
  try {
    return (await parseSecretKey(raw, name)).address;
  } catch {
    return null; // the message never contains the key, but nothing here needs it either
  }
}

/** ProgramData account: u32 variant (3), u64 slot, Option<Pubkey> upgrade authority (tag at byte 12, key at 13..45). */
function upgradeAuthorityOf(d: Uint8Array): string | null {
  if (d.length < 45 || new DataView(d.buffer, d.byteOffset).getUint32(0, true) !== 3) return null;
  return d[12] === 1 ? b58encode(d.slice(13, 45)) : null;
}

/** Feature account that enables SBPF v3 programs (our binary is built with `--arch v3`): data is Option<u64>, byte 0 = 1 once active. */
const SBPF_V3_FEATURE = '5cC3foj77CWun58pC51ebHFUWavHWKarWyR5UUik7dnC';

async function phoenixGated(): Promise<boolean | null> {
  try {
    const r = await fetch(`${PHOENIX_API}/v1/view/exchange/status`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const j: any = await r.json();
    return typeof j.gated === 'boolean' ? j.gated : null;
  } catch {
    return null;
  }
}

async function gather(): Promise<Facts> {
  const now = Math.floor(Date.now() / 1000);
  const genesisHash = await rpcCall<string>('getGenesisHash').catch(() => null);
  const optionMarkets = MARKETS.filter((m) => m.options);
  const [cfgAddr, poolAddr, pdAddr] = await Promise.all([findConfig(), findPool(), findProgramData()]);
  const mktAddrs = await Promise.all(optionMarkets.map((m) => findMarketPda(m.mint)));
  const addrs = [cfgAddr, poolAddr, pdAddr, SBPF_V3_FEATURE, ...mktAddrs];
  const got = genesisHash ? await getMultipleAccounts(addrs) : { slot: 0, values: addrs.map(() => null) };
  const [cfgAcc, poolAcc, pdAcc, featAcc, ...mktAccs] = got.values;
  if (cfgAcc && cfgAcc.owner !== PROGRAM_ID) throw new Error(`the config PDA is owned by ${cfgAcc.owner}, not by the program ${PROGRAM_ID}`);
  if (pdAcc && pdAcc.owner !== BPF_UPGRADEABLE_LOADER) throw new Error(`program-data account has owner ${pdAcc.owner}`);

  const [quoter, operator] = await Promise.all([keyAddress('QUOTER_SECRET_KEY'), keyAddress('OPERATOR_SECRET_KEY')]);
  const operatorLamports = operator && genesisHash ? (await rpcCall<{ value: number }>('getBalance', [operator]).catch(() => null))?.value ?? null : null;

  return {
    genesisHash,
    rpcPublic: RPC_IS_PUBLIC,
    sbpfV3Enabled: genesisHash ? !!featAcc && featAcc.data.length > 0 && featAcc.data[0] === 1 : null,
    program: pdAcc ? { hasData: true, upgradeAuthority: upgradeAuthorityOf(pdAcc.data) } : null,
    config: cfgAcc ? decodeConfig(cfgAcc.data) : null,
    pool: poolAcc ? decodePool(poolAcc.data) : null,
    markets: optionMarkets.map((m, i) => ({ symbol: m.symbol, acct: mktAccs[i] ? decodeMarket(mktAccs[i]!.data) : null })),
    quoter,
    operator,
    operatorLamports,
    corsOrigins: CORS_ORIGINS.length,
    quoteAuth: QUOTE_AUTH,
    jupiterKeyed: !!JUPITER_API_KEY,
    builderConfigured: !!PHOENIX_BUILDER_AUTHORITY && !!PHOENIX_FEE_COLLECTOR_TRADER,
    phoenixGated: await phoenixGated(),
    now,
  };
}

const TAG = { ok: '[ ok ]', todo: '[todo]', warn: '[warn]', fail: '[FAIL]' } as const;

console.log(`preflight: program ${PROGRAM_ID}\n           rpc ${new URL(RPC_URL).host}${RPC_IS_PUBLIC ? ' (public)' : ''}\n`);
const checks = evaluate(await gather());
for (const c of checks) console.log(`${TAG[c.level]} ${c.what}${c.detail ? `: ${c.detail}` : ''}`);
const n = (l: string) => checks.filter((c) => c.level === l).length;
console.log(`\n${n('ok')} ok, ${n('todo')} for the owner, ${n('warn')} warnings, ${n('fail')} failing`);
process.exit(exitCode(checks));
