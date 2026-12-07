// Minimal Solana JSON-RPC client over fetch (reads), with spacing for the public endpoint and 429 back-off.
import { RPC_URL, RPC_IS_PUBLIC } from './config.ts';
import { b58encode } from './keys.ts';

export class RpcError extends Error {
  code: number;
  data: any;
  constructor(message: string, code: number, data?: any) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// public mainnet-beta allows ~100 requests / 10 s per IP; stay well below
const SPACING_MS = RPC_IS_PUBLIC ? 150 : 0;
let nextSlot = 0;
let id = 0;
export const rpcStats = { calls: 0, errors: 0, lastError: '' as string };

export async function rpcCall<T = any>(method: string, params: any[] = [], retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (SPACING_MS) {
      const now = Date.now();
      const wait = Math.max(0, nextSlot - now);
      nextSlot = Math.max(now, nextSlot) + SPACING_MS;
      if (wait) await sleep(wait);
    }
    rpcStats.calls++;
    try {
      const r = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        signal: AbortSignal.timeout(25_000),
      });
      if (r.status === 429 || r.status >= 500) throw new RpcError(`HTTP ${r.status} from RPC`, r.status);
      const j: any = await r.json();
      if (j.error) throw new RpcError(j.error.message || 'RPC error', j.error.code ?? 0, j.error.data);
      return j.result as T;
    } catch (e: any) {
      const retryable = !(e instanceof RpcError) || e.code === 429 || e.code >= 500;
      rpcStats.errors++;
      rpcStats.lastError = `${method}: ${e.message}`;
      if (!retryable || attempt >= retries) throw e;
      await sleep(600 * 2 ** attempt);
    }
  }
}

const fromB64 = (d: any): Uint8Array | null => (Array.isArray(d) && typeof d[0] === 'string' ? new Uint8Array(Buffer.from(d[0], 'base64')) : null);

export type RawAccount = { data: Uint8Array; owner: string; lamports: number };

/** Up to any number of accounts (chunks of 100). Missing accounts come back as null. */
export async function getMultipleAccounts(addrs: string[], commitment = 'confirmed'): Promise<{ slot: number; values: (RawAccount | null)[] }> {
  const values: (RawAccount | null)[] = [];
  let slot = 0;
  for (let i = 0; i < addrs.length; i += 100) {
    const chunk = addrs.slice(i, i + 100);
    const res = await rpcCall<any>('getMultipleAccounts', [chunk, { encoding: 'base64', commitment }]);
    slot = Math.max(slot, Number(res.context?.slot ?? 0));
    for (const v of res.value) values.push(v ? { data: fromB64(v.data)!, owner: v.owner, lamports: Number(v.lamports) } : null);
  }
  return { slot, values };
}

export async function getAccount(addr: string): Promise<{ slot: number; value: RawAccount | null }> {
  const r = await getMultipleAccounts([addr]);
  return { slot: r.slot, value: r.values[0] };
}

export type Memcmp = { offset: number; bytes: Uint8Array };
export async function getProgramAccounts(programId: string, opts: { dataSize?: number; memcmp?: Memcmp[] }): Promise<{ pubkey: string; data: Uint8Array }[]> {
  const filters: any[] = [];
  if (opts.dataSize !== undefined) filters.push({ dataSize: opts.dataSize });
  for (const m of opts.memcmp || []) filters.push({ memcmp: { offset: m.offset, bytes: b58encode(m.bytes), encoding: 'base58' } });
  const res = await rpcCall<any[]>('getProgramAccounts', [programId, { encoding: 'base64', commitment: 'confirmed', filters }]);
  return res.map((x: any) => ({ pubkey: x.pubkey, data: fromB64(x.account.data)! }));
}

/** SPL / Token-2022 token account balance: u64 at offset 64 of the base layout. */
export function tokenAmount(acc: RawAccount | null): bigint {
  if (!acc || acc.data.length < 72) return 0n;
  return new DataView(acc.data.buffer, acc.data.byteOffset).getBigUint64(64, true);
}

export type SigInfo = { signature: string; slot: number; err: any; blockTime: number | null };
export const getSignaturesForAddress = (addr: string, opts: { before?: string; until?: string; limit?: number }) =>
  rpcCall<SigInfo[]>('getSignaturesForAddress', [addr, { commitment: 'confirmed', ...opts }]);

export const getTransaction = (sig: string) =>
  rpcCall<any>('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
