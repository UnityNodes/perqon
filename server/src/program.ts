// Byte-exact client of the Vita program (program/INTERFACE.md v1): PDAs, account and event decoders,
// the 190-byte Quote, the Ed25519 verify instruction and builders for every program instruction.
import { address, getAddressEncoder, getProgramDerivedAddress, AccountRole, type Address, type Instruction } from '@solana/kit';
import { PROGRAM_ID, USDC_MINT } from './config.ts';
import { b58encode, b58decode } from './keys.ts';

export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const ED25519_PROGRAM = 'Ed25519SigVerify111111111111111111111111111';
export const INSTRUCTIONS_SYSVAR = 'Sysvar1nstructions1111111111111111111111111';
export const BPF_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
export const ZERO_PUBKEY = SYSTEM_PROGRAM; // 32 zero bytes in base58

export const ACTIONS = ['UserSellsCall', 'UserSellsPut', 'UserBuysCall', 'UserBuysPut', 'Close'] as const;
export const STATES = ['Open', 'Exercised', 'Settled', 'Expired', 'Closed'] as const;
export const QUOTE_SIZE = 190;
export const ED25519_IX_SIZE = 16 + 32 + 64 + QUOTE_SIZE;

/* ======================== layouts ======================== */
type FieldType = 'u8' | 'u16' | 'u32' | 'u64' | 'i64' | 'pubkey' | 'b16' | 'b32' | 'b64' | 'pad1' | 'pad2' | 'pad3' | 'pad4';
type Layout = readonly (readonly [string, FieldType])[];
const SIZE: Record<FieldType, number> = { u8: 1, u16: 2, u32: 4, u64: 8, i64: 8, pubkey: 32, b16: 16, b32: 32, b64: 64, pad1: 1, pad2: 2, pad3: 3, pad4: 4 };

export const layoutSize = (l: Layout) => l.reduce((a, [, t]) => a + SIZE[t], 0);
/** Offset of each field, for tests against INTERFACE.md. */
export function layoutOffsets(l: Layout): Record<string, number> {
  const out: Record<string, number> = {};
  let o = 0;
  for (const [n, t] of l) {
    out[n] = o;
    o += SIZE[t];
  }
  return out;
}

function decode(l: Layout, data: Uint8Array, start = 0): Record<string, any> {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: Record<string, any> = {};
  let o = start;
  for (const [n, t] of l) {
    switch (t) {
      case 'u8': out[n] = dv.getUint8(o); break;
      case 'u16': out[n] = dv.getUint16(o, true); break;
      case 'u32': out[n] = dv.getUint32(o, true); break;
      case 'u64': out[n] = dv.getBigUint64(o, true); break;
      case 'i64': out[n] = dv.getBigInt64(o, true); break;
      case 'pubkey': out[n] = b58encode(data.slice(o, o + 32)); break;
      case 'b16': case 'b32': case 'b64': out[n] = data.slice(o, o + SIZE[t]); break;
      default: break; // padding
    }
    o += SIZE[t];
  }
  return out;
}

export const CONFIG_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['deskPaused', 'u8'], ['marketCount', 'u8'],
  ['feeBps', 'u16'], ['lockedBps', 'u16'], ['premiumBudgetBps', 'u16'], ['strikeCapBps', 'u16'], ['seniorRatio', 'u16'], ['_pad', 'pad2'],
  ['admin', 'pubkey'], ['quoter', 'pubkey'], ['operator', 'pubkey'], ['usdcMint', 'pubkey'],
  ['strikeCapMin', 'u64'], ['seniorCapTotal', 'u64'], ['seniorCapWallet', 'u64'], ['rebalanceCap', 'u64'],
  ['exerciseWindowS', 'i64'], ['minTenorS', 'i64'], ['closeCutoffS', 'i64'], ['pauseGraceS', 'i64'],
] as const;
export const MARKET_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['enabled', 'u8'], ['decimals', 'u8'], ['index', 'u8'], ['_pad', 'pad3'],
  ['mint', 'pubkey'], ['poolVault', 'pubkey'],
  ['minSizeRaw', 'u64'], ['maxSizeRaw', 'u64'], ['writtenCallsRaw', 'u64'], ['oiRaw', 'u64'], ['lastRollPrice', 'u64'],
] as const;
export const POSITION_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['action', 'u8'], ['isCall', 'u8'], ['poolIsWriter', 'u8'], ['state', 'u8'], ['pauseSeen', 'u8'], ['_pad', 'pad1'],
  ['quoteId', 'b16'], ['mint', 'pubkey'], ['user', 'pubkey'], ['tokenVault', 'pubkey'], ['usdcVault', 'pubkey'],
  ['strikePerToken', 'u64'], ['sizeRaw', 'u64'], ['strikeUsdc', 'u64'], ['expiryTs', 'i64'], ['premium', 'u64'], ['fee', 'u64'],
  ['collateralRecorded', 'u64'], ['epoch', 'u32'], ['_pad2', 'pad4'],
  ['openedTs', 'i64'], ['exercisedTs', 'i64'], ['pauseTs', 'i64'], ['resumeTs', 'i64'], ['closedTs', 'i64'], ['multBits', 'u64'],
] as const;
export const POOL_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['_pad', 'pad2'], ['epoch', 'u32'], ['epochStartTs', 'i64'], ['epochEndTs', 'i64'],
  ['seniorShares', 'u64'], ['seniorNav', 'u64'], ['juniorNav', 'u64'], ['navStart', 'u64'], ['pendingUsdc', 'u64'],
  ['withdrawSharesPending', 'u64'], ['claimableUsdc', 'u64'], ['juniorPending', 'u64'], ['juniorWithdrawPending', 'u64'],
  ['juniorClaimable', 'u64'], ['lockedUsdc', 'u64'], ['premiumPaidEpoch', 'u64'], ['premiumInEpoch', 'u64'], ['feesInEpoch', 'u64'],
  ['sharePriceE12', 'u64'], ['openPositions', 'u32'], ['_pad2', 'pad4'], ['totalPositions', 'u64'], ['usdcVault', 'pubkey'],
] as const;
export const MEMBER_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['_pad', 'pad2'], ['pendingEpoch', 'u32'], ['owner', 'pubkey'],
  ['shares', 'u64'], ['pendingDeposit', 'u64'], ['pendingWithdrawShares', 'u64'], ['claimable', 'u64'], ['depositedTotal', 'u64'], ['withdrawnTotal', 'u64'],
] as const;
export const EPOCH_LAYOUT = [
  ['tag', 'u8'], ['bump', 'u8'], ['_pad', 'pad2'], ['epoch', 'u32'], ['startTs', 'i64'], ['endTs', 'i64'], ['rolledTs', 'i64'],
  ['navStart', 'u64'], ['navEnd', 'u64'], ['juniorStart', 'u64'], ['seniorStart', 'u64'], ['juniorEnd', 'u64'], ['seniorEnd', 'u64'],
  ['result', 'i64'], ['sharePriceE12', 'u64'], ['depositsConverted', 'u64'], ['sharesMinted', 'u64'], ['withdrawShares', 'u64'],
  ['withdrawUsdc', 'u64'], ['premiumIn', 'u64'], ['premiumPaid', 'u64'], ['feesIn', 'u64'], ['pricesHash', 'b32'],
] as const;

export const ACCOUNT_SIZES = { config: 208, market: 112, position: 264, pool: 192, member: 88, epoch: 184 } as const;
export const ACCOUNT_TAGS = { config: 1, market: 2, position: 3, pool: 4, member: 5, epoch: 6 } as const;

export type ConfigAcct = {
  tag: number; bump: number; deskPaused: number; marketCount: number; feeBps: number; lockedBps: number; premiumBudgetBps: number;
  strikeCapBps: number; seniorRatio: number; admin: string; quoter: string; operator: string; usdcMint: string;
  strikeCapMin: bigint; seniorCapTotal: bigint; seniorCapWallet: bigint; rebalanceCap: bigint;
  exerciseWindowS: bigint; minTenorS: bigint; closeCutoffS: bigint; pauseGraceS: bigint;
};
export type MarketAcct = {
  tag: number; bump: number; enabled: number; decimals: number; index: number; mint: string; poolVault: string;
  minSizeRaw: bigint; maxSizeRaw: bigint; writtenCallsRaw: bigint; oiRaw: bigint; lastRollPrice: bigint;
};
export type PositionAcct = {
  tag: number; bump: number; action: number; isCall: number; poolIsWriter: number; state: number; pauseSeen: number;
  quoteId: Uint8Array; mint: string; user: string; tokenVault: string; usdcVault: string;
  strikePerToken: bigint; sizeRaw: bigint; strikeUsdc: bigint; expiryTs: bigint; premium: bigint; fee: bigint;
  collateralRecorded: bigint; epoch: number; openedTs: bigint; exercisedTs: bigint; pauseTs: bigint; resumeTs: bigint; closedTs: bigint; multBits: bigint;
};
export type PoolAcct = {
  tag: number; bump: number; epoch: number; epochStartTs: bigint; epochEndTs: bigint; seniorShares: bigint; seniorNav: bigint; juniorNav: bigint;
  navStart: bigint; pendingUsdc: bigint; withdrawSharesPending: bigint; claimableUsdc: bigint; juniorPending: bigint; juniorWithdrawPending: bigint;
  juniorClaimable: bigint; lockedUsdc: bigint; premiumPaidEpoch: bigint; premiumInEpoch: bigint; feesInEpoch: bigint; sharePriceE12: bigint;
  openPositions: number; totalPositions: bigint; usdcVault: string;
};
export type MemberAcct = {
  tag: number; bump: number; pendingEpoch: number; owner: string; shares: bigint; pendingDeposit: bigint; pendingWithdrawShares: bigint;
  claimable: bigint; depositedTotal: bigint; withdrawnTotal: bigint;
};
export type EpochAcct = {
  tag: number; bump: number; epoch: number; startTs: bigint; endTs: bigint; rolledTs: bigint; navStart: bigint; navEnd: bigint;
  juniorStart: bigint; seniorStart: bigint; juniorEnd: bigint; seniorEnd: bigint; result: bigint; sharePriceE12: bigint;
  depositsConverted: bigint; sharesMinted: bigint; withdrawShares: bigint; withdrawUsdc: bigint; premiumIn: bigint; premiumPaid: bigint;
  feesIn: bigint; pricesHash: Uint8Array;
};

function decodeAccount<T>(kind: keyof typeof ACCOUNT_SIZES, l: Layout, data: Uint8Array): T {
  if (data.length !== ACCOUNT_SIZES[kind]) throw new Error(`${kind}: expected ${ACCOUNT_SIZES[kind]} bytes, got ${data.length}`);
  if (data[0] !== ACCOUNT_TAGS[kind]) throw new Error(`${kind}: tag ${data[0]}, expected ${ACCOUNT_TAGS[kind]}`);
  return decode(l, data) as T;
}
export const decodeConfig = (d: Uint8Array) => decodeAccount<ConfigAcct>('config', CONFIG_LAYOUT, d);
export const decodeMarket = (d: Uint8Array) => decodeAccount<MarketAcct>('market', MARKET_LAYOUT, d);
export const decodePosition = (d: Uint8Array) => decodeAccount<PositionAcct>('position', POSITION_LAYOUT, d);
export const decodePool = (d: Uint8Array) => decodeAccount<PoolAcct>('pool', POOL_LAYOUT, d);
export const decodeMember = (d: Uint8Array) => decodeAccount<MemberAcct>('member', MEMBER_LAYOUT, d);
export const decodeEpoch = (d: Uint8Array) => decodeAccount<EpochAcct>('epoch', EPOCH_LAYOUT, d);

/** f64 multiplier from its raw bits (Position.mult_bits, Fill.mult_bits). */
export function f64FromBits(bits: bigint): number {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, bits, true);
  return dv.getFloat64(0, true);
}
export function f64ToBits(x: number): bigint {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, x, true);
  return dv.getBigUint64(0, true);
}

/* ======================== events ======================== */
export const EVENT_LAYOUTS: Record<number, { name: string; layout: Layout }> = {
  1: { name: 'Fill', layout: [['position', 'pubkey'], ['user', 'pubkey'], ['mint', 'pubkey'], ['action', 'u8'], ['strikePerToken', 'u64'], ['sizeRaw', 'u64'], ['expiryTs', 'i64'], ['premium', 'u64'], ['fee', 'u64'], ['epoch', 'u32'], ['multBits', 'u64'], ['ts', 'i64']] },
  2: { name: 'Close', layout: [['position', 'pubkey'], ['user', 'pubkey'], ['premium', 'u64'], ['fee', 'u64'], ['ts', 'i64']] },
  3: { name: 'Exercise', layout: [['position', 'pubkey'], ['signer', 'pubkey'], ['ts', 'i64']] },
  4: { name: 'Settle', layout: [['position', 'pubkey'], ['tokenAmount', 'u64'], ['usdcAmount', 'u64'], ['ts', 'i64']] },
  5: { name: 'Collect', layout: [['position', 'pubkey'], ['returned', 'u64'], ['ts', 'i64']] },
  6: { name: 'ShortVault', layout: [['position', 'pubkey'], ['recorded', 'u64'], ['actual', 'u64']] },
  7: { name: 'PauseNoted', layout: [['position', 'pubkey'], ['paused', 'u8'], ['ts', 'i64']] },
  8: { name: 'Deposit', layout: [['owner', 'pubkey'], ['amount', 'u64'], ['epoch', 'u32'], ['ts', 'i64']] },
  9: { name: 'WithdrawRequest', layout: [['owner', 'pubkey'], ['shares', 'u64'], ['epoch', 'u32'], ['ts', 'i64']] },
  10: { name: 'Claim', layout: [['owner', 'pubkey'], ['amount', 'u64'], ['ts', 'i64']] },
  11: { name: 'Roll', layout: [['epoch', 'u32'], ['navStart', 'u64'], ['navEnd', 'u64'], ['result', 'i64'], ['juniorEnd', 'u64'], ['seniorEnd', 'u64'], ['sharePriceE12', 'u64'], ['nextEndTs', 'i64'], ['pricesHash', 'b32'], ['ts', 'i64']] },
  12: { name: 'FeeSweep', layout: [['payer', 'pubkey'], ['amount', 'u64'], ['kind', 'u8'], ['ts', 'i64']] },
  13: { name: 'ConfigChanged', layout: [['admin', 'pubkey'], ['what', 'u8'], ['ts', 'i64']] },
  14: { name: 'Rebalance', layout: [['mint', 'pubkey'], ['side', 'u8'], ['tokenAmount', 'u64'], ['usdcAmount', 'u64'], ['refSig', 'b64'], ['ts', 'i64']] },
  15: { name: 'Junior', layout: [['kind', 'u8'], ['amount', 'u64'], ['ts', 'i64']] },
};
export type VitaEvent = { tag: number; name: string; [k: string]: any };

/** Decodes one `sol_log_data` payload. Returns null for an unknown tag or a payload shorter than its layout. */
export function decodeEvent(data: Uint8Array): VitaEvent | null {
  if (data.length < 1) return null;
  const spec = EVENT_LAYOUTS[data[0]];
  if (!spec) return null;
  if (data.length < 1 + layoutSize(spec.layout)) return null;
  return { tag: data[0], name: spec.name, ...decode(spec.layout, data, 1) };
}

/**
 * `Program data:` payloads emitted by `programId` itself (not by other programs in the same transaction).
 * Tracks the invoke stack from `Program X invoke [n]` / `Program X success|failed` lines.
 * One `Program data:` line can hold several space-separated base64 slices; they are concatenated.
 */
export function extractProgramData(logs: readonly string[], programId = PROGRAM_ID): Uint8Array[] {
  const stack: string[] = [];
  const out: Uint8Array[] = [];
  for (const line of logs) {
    let m: RegExpExecArray | null;
    if ((m = /^Program (\S+) invoke \[\d+\]$/.exec(line))) stack.push(m[1]);
    else if ((m = /^Program (\S+) (success|failed)/.exec(line))) {
      if (stack[stack.length - 1] === m[1]) stack.pop();
    } else if (line.startsWith('Program data: ') && stack[stack.length - 1] === programId) {
      const parts = line.slice('Program data: '.length).trim().split(/\s+/).filter(Boolean);
      const bufs = parts.map((p) => Buffer.from(p, 'base64'));
      out.push(new Uint8Array(Buffer.concat(bufs)));
    }
  }
  return out;
}
export const parseEvents = (logs: readonly string[], programId = PROGRAM_ID) =>
  extractProgramData(logs, programId).map(decodeEvent).filter((e): e is VitaEvent => e !== null);

/* ======================== quote ======================== */
export type Quote = {
  version: number; program: string; mint: string; action: number; strikePerToken: bigint; sizeRaw: bigint; expiryTs: bigint;
  premium: bigint; wallet: string; epoch: number; validUntil: bigint; quoteId: Uint8Array; position: string;
};
export const QUOTE_OFFSETS = { version: 0, program: 1, mint: 33, action: 65, strikePerToken: 66, sizeRaw: 74, expiryTs: 82, premium: 90, wallet: 98, epoch: 130, validUntil: 134, quoteId: 142, position: 158 } as const;

function pk32(s: string, what: string): Uint8Array {
  const b = b58decode(s);
  if (b.length !== 32) throw new Error(`${what}: not a 32-byte public key`);
  return b;
}

export function encodeQuote(q: Quote): Uint8Array {
  const b = new Uint8Array(QUOTE_SIZE);
  const dv = new DataView(b.buffer);
  if (q.quoteId.length !== 16) throw new Error('quote_id must be 16 bytes');
  dv.setUint8(QUOTE_OFFSETS.version, q.version);
  b.set(pk32(q.program, 'program'), QUOTE_OFFSETS.program);
  b.set(pk32(q.mint, 'mint'), QUOTE_OFFSETS.mint);
  dv.setUint8(QUOTE_OFFSETS.action, q.action);
  dv.setBigUint64(QUOTE_OFFSETS.strikePerToken, q.strikePerToken, true);
  dv.setBigUint64(QUOTE_OFFSETS.sizeRaw, q.sizeRaw, true);
  dv.setBigInt64(QUOTE_OFFSETS.expiryTs, q.expiryTs, true);
  dv.setBigUint64(QUOTE_OFFSETS.premium, q.premium, true);
  b.set(pk32(q.wallet, 'wallet'), QUOTE_OFFSETS.wallet);
  dv.setUint32(QUOTE_OFFSETS.epoch, q.epoch, true);
  dv.setBigInt64(QUOTE_OFFSETS.validUntil, q.validUntil, true);
  b.set(q.quoteId, QUOTE_OFFSETS.quoteId);
  b.set(pk32(q.position, 'position'), QUOTE_OFFSETS.position);
  return b;
}

export function decodeQuote(b: Uint8Array): Quote {
  if (b.length !== QUOTE_SIZE) throw new Error(`quote must be ${QUOTE_SIZE} bytes`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    version: dv.getUint8(0),
    program: b58encode(b.slice(1, 33)),
    mint: b58encode(b.slice(33, 65)),
    action: dv.getUint8(65),
    strikePerToken: dv.getBigUint64(66, true),
    sizeRaw: dv.getBigUint64(74, true),
    expiryTs: dv.getBigInt64(82, true),
    premium: dv.getBigUint64(90, true),
    wallet: b58encode(b.slice(98, 130)),
    epoch: dv.getUint32(130, true),
    validUntil: dv.getBigInt64(134, true),
    quoteId: b.slice(142, 158),
    position: b58encode(b.slice(158, 190)),
  };
}

/** Fee the program charges: premium × fee_bps / 10000 (integer floor), only when the user sells. */
export const feeOf = (premium: bigint, feeBps: number) => (premium * BigInt(feeBps)) / 10_000n;
/** strike_usdc = strike_per_token × size_raw / 1e8 (floor). */
export const strikeUsdcOf = (strikePerToken: bigint, sizeRaw: bigint) => (strikePerToken * sizeRaw) / 100_000_000n;

/** Data of the Ed25519SigVerify instruction that must sit right before fill/close. */
export function ed25519IxData(pubkey: Uint8Array, signature: Uint8Array, message: Uint8Array): Uint8Array {
  if (pubkey.length !== 32 || signature.length !== 64 || message.length !== QUOTE_SIZE) throw new Error('bad ed25519 ix input sizes');
  const b = new Uint8Array(ED25519_IX_SIZE);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, 1); // num_signatures
  dv.setUint8(1, 0); // padding
  dv.setUint16(2, 48, true); // signature_offset
  dv.setUint16(4, 0xffff, true); // signature_instruction_index
  dv.setUint16(6, 16, true); // public_key_offset
  dv.setUint16(8, 0xffff, true); // public_key_instruction_index
  dv.setUint16(10, 112, true); // message_data_offset
  dv.setUint16(12, QUOTE_SIZE, true); // message_data_size
  dv.setUint16(14, 0xffff, true); // message_instruction_index
  b.set(pubkey, 16);
  b.set(signature, 48);
  b.set(message, 112);
  return b;
}
export const ed25519Instruction = (pubkey: Uint8Array, signature: Uint8Array, message: Uint8Array): Instruction => ({
  programAddress: address(ED25519_PROGRAM),
  accounts: [],
  data: ed25519IxData(pubkey, signature, message),
});

/* ======================== PDAs ======================== */
const enc = getAddressEncoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const pdaCache = new Map<string, string>();
async function pda(programId: string, seeds: Uint8Array[]): Promise<string> {
  const key = programId + ':' + seeds.map((s) => Buffer.from(s).toString('hex')).join(':');
  const hit = pdaCache.get(key);
  if (hit) return hit;
  const [a] = await getProgramDerivedAddress({ programAddress: address(programId), seeds });
  pdaCache.set(key, a);
  return a;
}
const pkBytes = (s: string) => new Uint8Array(enc.encode(address(s)));
const u32le = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};

export const findConfig = (programId = PROGRAM_ID) => pda(programId, [utf8('config')]);
export const findPool = (programId = PROGRAM_ID) => pda(programId, [utf8('pool')]);
export const findMarket = (mint: string, programId = PROGRAM_ID) => pda(programId, [utf8('market'), pkBytes(mint)]);
export const findPosition = (quoteId: Uint8Array, programId = PROGRAM_ID) => {
  if (quoteId.length !== 16) throw new Error('quote_id must be 16 bytes');
  return pda(programId, [utf8('pos'), quoteId]);
};
export const findMember = (owner: string, programId = PROGRAM_ID) => pda(programId, [utf8('member'), pkBytes(owner)]);
export const findEpoch = (epoch: number, programId = PROGRAM_ID) => pda(programId, [utf8('epoch'), u32le(epoch)]);
/** BPF upgradeable loader ProgramData account of the program (InitConfig account 8). */
export const findProgramData = (programId = PROGRAM_ID) => pda(BPF_UPGRADEABLE_LOADER, [pkBytes(programId)]);
/** Associated token account: seeds [owner, token_program, mint] under the ATA program. Works for off-curve (PDA) owners. */
export const findAta = (owner: string, mint: string, tokenProgram: string) => pda(ATA_PROGRAM, [pkBytes(owner), pkBytes(tokenProgram), pkBytes(mint)]);
export const xstockAta = (owner: string, mint: string) => findAta(owner, mint, TOKEN_2022_PROGRAM);
export const usdcAta = (owner: string, usdcMint = USDC_MINT) => findAta(owner, usdcMint, TOKEN_PROGRAM);

/* ======================== instructions ======================== */
const R = AccountRole.READONLY, W = AccountRole.WRITABLE, S = AccountRole.READONLY_SIGNER, SW = AccountRole.WRITABLE_SIGNER;
const meta = (a: string, role: AccountRole) => ({ address: address(a) as Address, role });
const ix = (programId: string, accounts: { address: Address; role: AccountRole }[], data: Uint8Array): Instruction => ({
  programAddress: address(programId), accounts, data,
});

/** Associated Token Account program, CreateIdempotent (tag 1): creates the ATA when missing, succeeds when it exists. `payer` signs and pays the rent. */
export async function createAtaIdempotentIx(payer: string, owner: string, mint: string, tokenProgram: string): Promise<Instruction> {
  const ata = await findAta(owner, mint, tokenProgram);
  return ix(ATA_PROGRAM, [meta(payer, SW), meta(ata, W), meta(owner, R), meta(mint, R), meta(SYSTEM_PROGRAM, R), meta(tokenProgram, R)], Uint8Array.of(1));
}

/** SPL Token / Token-2022 MintToChecked (tag 14, same layout in both programs): fails unless the mint has exactly `decimals`. */
export function mintToCheckedIx(mint: string, destination: string, authority: string, amount: bigint, decimals: number, tokenProgram: string): Instruction {
  const d = new Uint8Array(10);
  d[0] = 14;
  new DataView(d.buffer).setBigUint64(1, amount, true);
  d[9] = decimals;
  return ix(tokenProgram, [meta(mint, W), meta(destination, W), meta(authority, S)], d);
}

/** Little-endian argument writer. */
class Args {
  private parts: Uint8Array[] = [];
  constructor(tag: number) { this.u8(tag); }
  private num(n: number, f: (dv: DataView) => void) { const b = new Uint8Array(n); f(new DataView(b.buffer)); this.parts.push(b); return this; }
  u8(v: number) { return this.num(1, (d) => d.setUint8(0, v)); }
  u16(v: number) { return this.num(2, (d) => d.setUint16(0, v, true)); }
  u32(v: number) { return this.num(4, (d) => d.setUint32(0, v, true)); }
  u64(v: bigint) { return this.num(8, (d) => d.setBigUint64(0, v, true)); }
  i64(v: bigint) { return this.num(8, (d) => d.setBigInt64(0, v, true)); }
  pubkey(s: string) { this.parts.push(pk32(s, 'pubkey arg')); return this; }
  bytes(b: Uint8Array, len: number) { if (b.length !== len) throw new Error(`expected ${len} bytes`); this.parts.push(b); return this; }
  done() { return new Uint8Array(Buffer.concat(this.parts)); }
}

export type Ctx = { programId?: string; usdcMint?: string };
const pid = (c?: Ctx) => c?.programId ?? PROGRAM_ID;
const usdc = (c?: Ctx) => c?.usdcMint ?? USDC_MINT;

export async function initConfigIx(a: { admin: string; quoter: string; operator: string; feeBps: number; epochEndTs: bigint }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.admin, SW), meta(await findConfig(p), W), meta(pool, W), meta(usdc(c), R), meta(await usdcAta(pool, usdc(c)), W),
    meta(TOKEN_PROGRAM, R), meta(ATA_PROGRAM, R), meta(SYSTEM_PROGRAM, R), meta(await findProgramData(p), R),
  ], new Args(0).pubkey(a.quoter).pubkey(a.operator).u16(a.feeBps).i64(a.epochEndTs).done());
}

export type SetConfigArgs = {
  newAdmin: string; quoter: string; operator: string; feeBps: number; lockedBps: number; premiumBudgetBps: number; strikeCapBps: number;
  seniorRatio: number; strikeCapMin: bigint; seniorCapTotal: bigint; seniorCapWallet: bigint; rebalanceCap: bigint;
  exerciseWindowS: bigint; minTenorS: bigint; closeCutoffS: bigint; pauseGraceS: bigint;
};
export async function setConfigIx(admin: string, a: SetConfigArgs, c?: Ctx) {
  const p = pid(c);
  return ix(p, [meta(admin, S), meta(await findConfig(p), W)], new Args(1)
    .pubkey(a.newAdmin).pubkey(a.quoter).pubkey(a.operator).u16(a.feeBps).u16(a.lockedBps).u16(a.premiumBudgetBps).u16(a.strikeCapBps)
    .u16(a.seniorRatio).u64(a.strikeCapMin).u64(a.seniorCapTotal).u64(a.seniorCapWallet).u64(a.rebalanceCap)
    .i64(a.exerciseWindowS).i64(a.minTenorS).i64(a.closeCutoffS).i64(a.pauseGraceS).done());
}

export async function setMarketIx(a: { admin: string; mint: string; enabled: boolean; minSizeRaw: bigint; maxSizeRaw: bigint }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.admin, SW), meta(await findConfig(p), W), meta(await findMarket(a.mint, p), W), meta(a.mint, R), meta(pool, R),
    meta(await xstockAta(pool, a.mint), W), meta(TOKEN_2022_PROGRAM, R), meta(ATA_PROGRAM, R), meta(SYSTEM_PROGRAM, R),
  ], new Args(2).u8(a.enabled ? 1 : 0).u64(a.minSizeRaw).u64(a.maxSizeRaw).done());
}

export async function setDeskPausedIx(admin: string, paused: boolean, c?: Ctx) {
  const p = pid(c);
  return ix(p, [meta(admin, S), meta(await findConfig(p), W)], new Args(3).u8(paused ? 1 : 0).done());
}

/** Every account Fill/Close/Exercise/Settle/Collect touch, derived from the position, its mint and its user. */
export async function positionAccounts(a: { position: string; mint: string; user: string; tokenVault?: string; usdcVault?: string }, c?: Ctx) {
  const p = pid(c);
  const u = usdc(c);
  const pool = await findPool(p);
  return {
    config: await findConfig(p),
    market: await findMarket(a.mint, p),
    mint: a.mint,
    usdcMint: u,
    position: a.position,
    positionTokenVault: a.tokenVault ?? (await xstockAta(a.position, a.mint)),
    positionUsdcVault: a.usdcVault ?? (await usdcAta(a.position, u)),
    pool,
    poolUsdcVault: await usdcAta(pool, u),
    poolTokenVault: await xstockAta(pool, a.mint),
    user: a.user,
    userToken: await xstockAta(a.user, a.mint),
    userUsdc: await usdcAta(a.user, u),
  };
}
export type PositionAccounts = Awaited<ReturnType<typeof positionAccounts>>;

/** Fill (tag 4) or Close (tag 5): 18 accounts, no args (the quote travels in the preceding Ed25519 instruction). */
export function fillOrCloseIx(tag: 4 | 5, x: PositionAccounts, c?: Ctx): Instruction {
  return ix(pid(c), [
    meta(x.user, SW), meta(x.config, R), meta(x.market, W), meta(x.mint, R), meta(x.usdcMint, R), meta(x.position, W),
    meta(x.positionTokenVault, W), meta(x.positionUsdcVault, W), meta(x.pool, W), meta(x.poolUsdcVault, W), meta(x.poolTokenVault, W),
    meta(x.userToken, W), meta(x.userUsdc, W), meta(TOKEN_2022_PROGRAM, R), meta(TOKEN_PROGRAM, R), meta(ATA_PROGRAM, R),
    meta(SYSTEM_PROGRAM, R), meta(INSTRUCTIONS_SYSVAR, R),
  ], new Uint8Array([tag]));
}
export const fillIx = (x: PositionAccounts, c?: Ctx) => fillOrCloseIx(4, x, c);
export const closeIx = (x: PositionAccounts, c?: Ctx) => fillOrCloseIx(5, x, c);

/** Exercise (tag 6): signer = the user if the user holds, the operator if the pool holds. */
export function exerciseIx(signer: string, x: PositionAccounts, c?: Ctx): Instruction {
  return ix(pid(c), [
    meta(signer, SW), meta(x.config, R), meta(x.market, W), meta(x.mint, R), meta(x.usdcMint, R), meta(x.position, W),
    meta(x.positionTokenVault, W), meta(x.positionUsdcVault, W), meta(x.pool, W), meta(x.poolUsdcVault, W), meta(x.poolTokenVault, W),
    meta(x.userToken, W), meta(x.userUsdc, W), meta(TOKEN_2022_PROGRAM, R), meta(TOKEN_PROGRAM, R),
  ], new Uint8Array([6]));
}

/** NotePaused (7) / NoteResumed (8): position [w], mint, config. */
export async function notePauseIx(tag: 7 | 8, position: string, mint: string, c?: Ctx): Promise<Instruction> {
  return ix(pid(c), [meta(position, W), meta(mint, R), meta(await findConfig(pid(c)), R)], new Uint8Array([tag]));
}

/** Settle (9) / Collect (10): 18 accounts; caller pays for a missing user ATA. */
export function settleOrCollectIx(tag: 9 | 10, caller: string, x: PositionAccounts, c?: Ctx): Instruction {
  return ix(pid(c), [
    meta(caller, SW), meta(x.config, R), meta(x.market, W), meta(x.mint, R), meta(x.usdcMint, R), meta(x.position, W),
    meta(x.positionTokenVault, W), meta(x.positionUsdcVault, W), meta(x.pool, W), meta(x.poolUsdcVault, W), meta(x.poolTokenVault, W),
    meta(x.user, W), meta(x.userToken, W), meta(x.userUsdc, W), meta(TOKEN_2022_PROGRAM, R), meta(TOKEN_PROGRAM, R),
    meta(ATA_PROGRAM, R), meta(SYSTEM_PROGRAM, R),
  ], new Uint8Array([tag]));
}

/** PoolDeposit (11). `epochRecord` = Epoch PDA of member.pending_epoch when it is < pool.epoch, else the pool account. */
export async function poolDepositIx(a: { owner: string; amount: bigint; epochRecord: string }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.owner, SW), meta(await findConfig(p), R), meta(pool, W), meta(await findMember(a.owner, p), W), meta(a.epochRecord, R),
    meta(await usdcAta(a.owner, usdc(c)), W), meta(await usdcAta(pool, usdc(c)), W), meta(usdc(c), R), meta(TOKEN_PROGRAM, R), meta(SYSTEM_PROGRAM, R),
  ], new Args(11).u64(a.amount).done());
}
export async function poolRequestWithdrawIx(a: { owner: string; shares: bigint; epochRecord: string }, c?: Ctx) {
  const p = pid(c);
  return ix(p, [
    meta(a.owner, S), meta(await findConfig(p), R), meta(await findPool(p), W), meta(await findMember(a.owner, p), W), meta(a.epochRecord, R),
  ], new Args(12).u64(a.shares).done());
}
export async function poolClaimIx(a: { owner: string; epochRecord: string }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.owner, S), meta(await findConfig(p), R), meta(pool, W), meta(await findMember(a.owner, p), W), meta(a.epochRecord, R),
    meta(await usdcAta(a.owner, usdc(c)), W), meta(await usdcAta(pool, usdc(c)), W), meta(usdc(c), R), meta(TOKEN_PROGRAM, R),
  ], new Args(13).done());
}
/** JuniorDeposit (14, amount) / JuniorClaim (16, no args). */
export async function juniorIx(tag: 14 | 16, admin: string, amount: bigint | null, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  const data = tag === 14 ? new Args(14).u64(amount ?? 0n).done() : new Args(16).done();
  return ix(p, [
    meta(admin, S), meta(await findConfig(p), R), meta(pool, W), meta(await usdcAta(admin, usdc(c)), W), meta(await usdcAta(pool, usdc(c)), W),
    meta(usdc(c), R), meta(TOKEN_PROGRAM, R),
  ], data);
}
export async function juniorWithdrawRequestIx(admin: string, amount: bigint, c?: Ctx) {
  const p = pid(c);
  return ix(p, [meta(admin, S), meta(await findConfig(p), R), meta(await findPool(p), W)], new Args(15).u64(amount).done());
}

/** PoolRoll (17). `markets` must be in index order 0..market_count-1, `prices` the same length. */
export async function poolRollIx(a: { operator: string; poolEpoch: number; nextEpochEndTs: bigint; pricesHash: Uint8Array; markets: { mint: string }[]; prices: bigint[] }, c?: Ctx) {
  if (a.markets.length !== a.prices.length) throw new Error('prices must match markets');
  if (a.markets.length > 255) throw new Error('too many markets');
  const p = pid(c);
  const pool = await findPool(p);
  const accounts = [
    meta(a.operator, SW), meta(await findConfig(p), R), meta(pool, W), meta(await findEpoch(a.poolEpoch, p), W),
    meta(await usdcAta(pool, usdc(c)), R), meta(SYSTEM_PROGRAM, R),
  ];
  for (const m of a.markets) accounts.push(meta(await findMarket(m.mint, p), W), meta(await xstockAta(pool, m.mint), R));
  const args = new Args(17).i64(a.nextEpochEndTs).bytes(a.pricesHash, 32).u8(a.prices.length);
  for (const x of a.prices) args.u64(x);
  return ix(p, accounts, args.done());
}

export async function operatorRebalanceIx(a: { operator: string; mint: string; side: 0 | 1; tokenAmount: bigint; usdcAmount: bigint; refSig: Uint8Array }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.operator, S), meta(await findConfig(p), R), meta(await findMarket(a.mint, p), R), meta(a.mint, R), meta(usdc(c), R), meta(pool, W),
    meta(await usdcAta(pool, usdc(c)), W), meta(await xstockAta(pool, a.mint), W), meta(await usdcAta(a.operator, usdc(c)), W),
    meta(await xstockAta(a.operator, a.mint), W), meta(TOKEN_2022_PROGRAM, R), meta(TOKEN_PROGRAM, R),
  ], new Args(18).u8(a.side).u64(a.tokenAmount).u64(a.usdcAmount).bytes(a.refSig, 64).done());
}

export async function feeSweepIx(a: { payer: string; amount: bigint; kind: 0 | 1 }, c?: Ctx) {
  const p = pid(c);
  const pool = await findPool(p);
  return ix(p, [
    meta(a.payer, S), meta(await findConfig(p), R), meta(pool, W), meta(await usdcAta(a.payer, usdc(c)), W), meta(await usdcAta(pool, usdc(c)), W),
    meta(usdc(c), R), meta(TOKEN_PROGRAM, R),
  ], new Args(19).u64(a.amount).u8(a.kind).done());
}

/** ComputeBudget SetComputeUnitPrice (instruction 3, u64 micro-lamports). */
export function computeUnitPriceIx(microLamports: number): Instruction {
  const d = new Uint8Array(9);
  d[0] = 3;
  new DataView(d.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: d };
}

/* ======================== errors ======================== */
export const PROGRAM_ERRORS: Record<number, [string, string]> = {
  6000: ['QuoteExpired', 'The price expired. Get a new one.'],
  6001: ['BadQuoteSignature', "This price wasn't signed by the Perqon desk."],
  6002: ['WrongWallet', 'This price was made for another wallet.'],
  6003: ['DeskPaused', 'Desk paused by our team. Exercise, close and collect still work.'],
  6004: ['MintPaused', '{TICKER} is paused by the issuer.'],
  6005: ['TransferHookSet', '{TICKER} now has a transfer hook. New positions are off.'],
  6006: ['CapReached', "The pool's limit for this strike is full."],
  6007: ['PoolBudgetReached', 'The pool has paid its premium budget for this epoch.'],
  6008: ['NoInventory', 'Calls on {TICKER} are sold out for this epoch.'],
  6009: ['OutsideWindow', 'This can only happen inside the exercise window, which opens at expiry.'],
  6010: ['TooCloseToExpiry', 'Too close to expiry for this. New positions and closes stop shortly before it.'],
  6011: ['RollNotReady', 'Some positions are not settled yet.'],
  6012: ['Unauthorized', "This wallet can't do that."],
  6013: ['BadAccount', 'Wrong account passed. Refresh and try again.'],
  6014: ['BadState', "This position can't do that in its current state."],
  6015: ['MarketDisabled', 'This market is off for now.'],
  6016: ['SizeOutOfRange', "Size is outside the desk's range."],
  6017: ['WrongEpoch', 'The pool rolled to a new week. Get a new price.'],
  6018: ['TrancheLimit', 'The pool is full for now.'],
  6019: ['MathOverflow', 'Amount too large.'],
  6020: ['BadPrices', 'Roll prices are missing or invalid.'],
  6021: ['InsufficientShares', "You don't have that many shares."],
  6022: ['NothingToClaim', 'Nothing to claim yet.'],
  6023: ['BadQuote', "This price doesn't match the position."],
  6024: ['NotPaused', "The token isn't paused."],
  6025: ['StillPaused', 'The token is still paused.'],
  6026: ['RollTooEarly', "The epoch hasn't ended yet."],
  6027: ['InsufficientFunds', "The pool doesn't have enough free USDC."],
};
export const deskPausedText = PROGRAM_ERRORS[6003][1];
export const errText = (code: number, ticker = '') => (PROGRAM_ERRORS[code]?.[1] ?? '').replace('{TICKER}', ticker);

/* ======================== perpetual options (everlasting) ======================== */
// Self-contained perp book (tags 7/8, ix 20-24). See INTERFACE.md "Perpetual options".

export const PERP_QUOTE_SIZE = 194;
export const PERP_STATES = ['Open', 'Closed', 'Liquidated'] as const;
export const PERP_KIND = { open: 0, funding: 1, settle: 2 } as const;
export const PERP_FUNDING_PERIOD_S = 86_400;

export const PERP_QUOTE_OFFSETS = {
  version: 0, program: 1, mint: 33, kind: 65, strikePerToken: 66, capPerToken: 74, sizeRaw: 82,
  markPerToken: 90, spotPerToken: 98, wallet: 106, validUntil: 138, quoteId: 146, position: 162,
} as const;

export type PerpQuote = {
  version: number; program: string; mint: string; kind: number;
  strikePerToken: bigint; capPerToken: bigint; sizeRaw: bigint; markPerToken: bigint; spotPerToken: bigint;
  wallet: string; validUntil: bigint; quoteId: Uint8Array; position: string;
};

export function encodePerpQuote(q: PerpQuote): Uint8Array {
  const b = new Uint8Array(PERP_QUOTE_SIZE);
  const dv = new DataView(b.buffer);
  if (q.quoteId.length !== 16) throw new Error('quote_id must be 16 bytes');
  const o = PERP_QUOTE_OFFSETS;
  dv.setUint8(o.version, q.version);
  b.set(pk32(q.program, 'program'), o.program);
  b.set(pk32(q.mint, 'mint'), o.mint);
  dv.setUint8(o.kind, q.kind);
  dv.setBigUint64(o.strikePerToken, q.strikePerToken, true);
  dv.setBigUint64(o.capPerToken, q.capPerToken, true);
  dv.setBigUint64(o.sizeRaw, q.sizeRaw, true);
  dv.setBigUint64(o.markPerToken, q.markPerToken, true);
  dv.setBigUint64(o.spotPerToken, q.spotPerToken, true);
  b.set(pk32(q.wallet, 'wallet'), o.wallet);
  dv.setBigInt64(o.validUntil, q.validUntil, true);
  b.set(q.quoteId, o.quoteId);
  b.set(pk32(q.position, 'position'), o.position);
  return b;
}

/** Ed25519SigVerify instruction for a 194-byte perp quote; must sit right before PerpOpen/Funding/Settle. */
export function perpEd25519IxData(pubkey: Uint8Array, signature: Uint8Array, message: Uint8Array): Uint8Array {
  if (pubkey.length !== 32 || signature.length !== 64 || message.length !== PERP_QUOTE_SIZE) throw new Error('bad perp ed25519 ix sizes');
  const b = new Uint8Array(16 + 32 + 64 + PERP_QUOTE_SIZE);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, 1);
  dv.setUint8(1, 0);
  dv.setUint16(2, 48, true);
  dv.setUint16(4, 0xffff, true);
  dv.setUint16(6, 16, true);
  dv.setUint16(8, 0xffff, true);
  dv.setUint16(10, 112, true);
  dv.setUint16(12, PERP_QUOTE_SIZE, true);
  dv.setUint16(14, 0xffff, true);
  b.set(pubkey, 16);
  b.set(signature, 48);
  b.set(message, 112);
  return b;
}
export const perpEd25519Instruction = (pubkey: Uint8Array, signature: Uint8Array, message: Uint8Array): Instruction => ({
  programAddress: address(ED25519_PROGRAM), accounts: [], data: perpEd25519IxData(pubkey, signature, message),
});

export const findPerpBook = (programId = PROGRAM_ID) => pda(programId, [utf8('perpbook')]);
export const findPerpPosition = (quoteId: Uint8Array, programId = PROGRAM_ID) => {
  if (quoteId.length !== 16) throw new Error('quote_id must be 16 bytes');
  return pda(programId, [utf8('perp'), quoteId]);
};
export const perpBookUsdc = async (usdcMint = USDC_MINT, programId = PROGRAM_ID) => usdcAta(await findPerpBook(programId), usdcMint);

export type PerpBookAcct = { bump: number; openCount: number; totalCount: bigint; collateralReserved: bigint; marginHeld: bigint; usdcVault: string; freeUsdc: (vaultAmount: bigint) => bigint };
export function decodePerpBook(d: Uint8Array): PerpBookAcct {
  if (d.length < 64 || d[0] !== 7) throw new Error('not a perp book account');
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const collateralReserved = dv.getBigUint64(16, true);
  const marginHeld = dv.getBigUint64(24, true);
  return {
    bump: dv.getUint8(1),
    openCount: dv.getUint32(4, true),
    totalCount: dv.getBigUint64(8, true),
    collateralReserved,
    marginHeld,
    usdcVault: b58encode(d.slice(32, 64)),
    freeUsdc: (v: bigint) => { const f = v - collateralReserved - marginHeld; return f > 0n ? f : 0n; },
  };
}

export type PerpPositionAcct = {
  bump: number; state: number; stateName: string; quoteId: Uint8Array; owner: string; mint: string;
  strikePerToken: bigint; capPerToken: bigint; sizeRaw: bigint; margin: bigint; reserved: bigint;
  fundingPaid: bigint; lastFundingTs: number; openedTs: number; closedTs: number;
};
export function decodePerpPosition(d: Uint8Array): PerpPositionAcct {
  if (d.length < 156 || d[0] !== 8) throw new Error('not a perp position account');
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const state = dv.getUint8(2);
  return {
    bump: dv.getUint8(1),
    state,
    stateName: PERP_STATES[state] ?? `State${state}`,
    quoteId: d.slice(4, 20),
    owner: b58encode(d.slice(20, 52)),
    mint: b58encode(d.slice(52, 84)),
    strikePerToken: dv.getBigUint64(84, true),
    capPerToken: dv.getBigUint64(92, true),
    sizeRaw: dv.getBigUint64(100, true),
    margin: dv.getBigUint64(108, true),
    reserved: dv.getBigUint64(116, true),
    fundingPaid: dv.getBigUint64(124, true),
    lastFundingTs: Number(dv.getBigInt64(132, true)),
    openedTs: Number(dv.getBigInt64(140, true)),
    closedTs: Number(dv.getBigInt64(148, true)),
  };
}

/** PerpSeed (20): operator seeds the book with USDC; creates it on first call. */
export async function perpSeedIx(a: { operator: string; amount: bigint }, c?: Ctx) {
  const p = pid(c), u = usdc(c);
  const book = await findPerpBook(p);
  return ix(p, [
    meta(a.operator, SW), meta(await findConfig(p), R), meta(book, W), meta(await usdcAta(book, u), W),
    meta(await usdcAta(a.operator, u), W), meta(u, R), meta(TOKEN_PROGRAM, R), meta(ATA_PROGRAM, R), meta(SYSTEM_PROGRAM, R),
  ], new Args(20).u64(a.amount).done());
}

/** PerpOpen (21): the quote travels in the preceding Ed25519 instruction. */
export async function perpOpenIx(a: { owner: string; position: string; margin: bigint }, c?: Ctx) {
  const p = pid(c), u = usdc(c);
  const book = await findPerpBook(p);
  return ix(p, [
    meta(a.owner, SW), meta(await findConfig(p), R), meta(book, W), meta(a.position, W), meta(await usdcAta(book, u), W),
    meta(await usdcAta(a.owner, u), W), meta(u, R), meta(TOKEN_PROGRAM, R), meta(SYSTEM_PROGRAM, R), meta(INSTRUCTIONS_SYSVAR, R),
  ], new Args(21).u64(a.margin).done());
}

/** PerpFunding (22): operator only; signed mark travels in the preceding Ed25519 instruction. */
export async function perpFundingIx(a: { operator: string; position: string }, c?: Ctx) {
  const p = pid(c);
  return ix(p, [
    meta(a.operator, S), meta(await findConfig(p), R), meta(await findPerpBook(p), W), meta(a.position, W), meta(INSTRUCTIONS_SYSVAR, R),
  ], new Uint8Array([22]));
}

/** PerpSettle (23): the holder closes and is paid; signed spot travels in the preceding Ed25519 instruction. */
export async function perpSettleIx(a: { owner: string; position: string }, c?: Ctx) {
  const p = pid(c), u = usdc(c);
  const book = await findPerpBook(p);
  return ix(p, [
    meta(a.owner, SW), meta(await findConfig(p), R), meta(book, W), meta(a.position, W), meta(await usdcAta(book, u), W),
    meta(await usdcAta(a.owner, u), W), meta(u, R), meta(TOKEN_PROGRAM, R), meta(INSTRUCTIONS_SYSVAR, R),
  ], new Uint8Array([23]));
}

/** PerpLiquidate (24): permissionless; only when margin == 0. */
export async function perpLiquidateIx(a: { caller: string; position: string }, c?: Ctx) {
  const p = pid(c);
  return ix(p, [meta(a.caller, S), meta(await findConfig(p), R), meta(await findPerpBook(p), W), meta(a.position, W)], new Uint8Array([24]));
}
