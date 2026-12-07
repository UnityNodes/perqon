// TOKENS_FILE: the token set of a network that is not mainnet (the devnet build uses mock mints, since the real xStocks
// and USDC exist on mainnet only). Pure parsing and merging; config.ts reads the file once at import.
//   { "network": "devnet", "usdc": "<classic SPL mint, 6 decimals>",
//     "markets": { "NVDAx": "<Token-2022 mint, 8 decimals>", ... } }
import { isPubkey } from './keys.ts';

export type Network = 'mainnet' | 'devnet';
export type Tokens = { network: Network; usdc: string | null; markets: Record<string, string> };

/** Throws `TOKENS_FILE <source>: <reason>`. `knownSymbols` are the market symbols the desk has (NVDAx, ...). */
export function parseTokens(text: string, source: string, knownSymbols: string[]): Tokens {
  const fail = (why: string): never => {
    throw new Error(`TOKENS_FILE ${source}: ${why}`);
  };
  let v: any;
  try {
    v = JSON.parse(text);
  } catch (e: any) {
    return fail(`not valid JSON (${e.message})`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('must be a JSON object');
  if (v.network !== 'devnet' && v.network !== 'mainnet') return fail('network must be "devnet" or "mainnet"');
  let usdc: string | null = null;
  if (v.usdc !== undefined) {
    if (!isPubkey(v.usdc)) return fail('usdc is not a Solana address');
    usdc = v.usdc;
  }
  if (!v.markets || typeof v.markets !== 'object' || Array.isArray(v.markets)) return fail('markets must be an object of symbol -> mint');
  const entries = Object.entries(v.markets as Record<string, unknown>);
  if (!entries.length) return fail('markets is empty');
  const seen = new Set<string>(usdc ? [usdc] : []);
  const markets: Record<string, string> = {};
  for (const [symbol, mint] of entries) {
    if (!knownSymbols.includes(symbol)) return fail(`unknown market "${symbol}" (known: ${knownSymbols.join(', ')})`);
    if (!isPubkey(mint)) return fail(`markets.${symbol} is not a Solana address`);
    if (seen.has(mint)) return fail(`markets.${symbol} has the same mint as another token in the file`);
    seen.add(mint);
    markets[symbol] = mint;
  }
  return { network: v.network, usdc, markets };
}

/**
 * Replaces each listed market's `mint` with the file's mint (the original mainnet mint stays in `priceMint`, the only
 * mint Jupiter knows). Markets the file does not list have no token on that network and are dropped.
 */
export function applyTokens<T extends { symbol: string; mint: string; priceMint: string }>(defs: T[], t: Tokens): T[] {
  return defs.filter((d) => t.markets[d.symbol] !== undefined).map((d) => ({ ...d, mint: t.markets[d.symbol], priceMint: d.priceMint }));
}
