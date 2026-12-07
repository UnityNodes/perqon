// Moving USDC in and out of a wallet's Phoenix account: the instructions Phoenix's own SDK builds
// (@ellipsis-labs/rise 0.12.1, client.ixs.buildDepositIxs / buildWithdrawIxs), written out here so the site needs no
// third-party package. test/perps-collateral.test.js compares every byte and account with what the SDK returned for
// the same wallet and amount (test/fixtures/phoenix-collateral.json, generated 2026-12-04).
//
// Deposit  = create the wallet's Phoenix USD token account, Ember swaps USDC for Phoenix USD, Phoenix credits the trader.
// Withdraw = Phoenix debits the trader to Phoenix USD, Ember swaps it back to USDC (the token account is approved first).
// The exchange addresses come from Phoenix's /v1/view/exchange/keys (desk: GET /api/perps/keys). The wallet needs a
// registered Phoenix account (lib/perps.js loadAccount); without one Phoenix rejects the transaction.
import { address, AccountRole, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';

export const PHOENIX = address('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');
const LOG_AUTHORITY = address('GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS');
const EMBER = address('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy');
const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYSTEM = address('11111111111111111111111111111111');

const DISC = {
  emberDeposit: 'f223c68952e1f2b6',
  emberWithdraw: 'b712469c946da122',
  depositFunds: 'ca2734d33514fa58',
  withdrawFunds: 'f1241d6fd01f68d9',
};

const R = AccountRole;
const enc = getAddressEncoder();
const hex = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));
const meta = (a, role) => ({ address: address(a), role });
const ro = (a) => meta(a, R.READONLY);
const w = (a) => meta(a, R.WRITABLE);
const rs = (a) => meta(a, R.READONLY_SIGNER);
const ws = (a) => meta(a, R.WRITABLE_SIGNER);

/** 6 USDC decimals: "12.5" -> 12_500_000n. Null for anything that is not a positive amount with at most 6 decimals. */
export function toRaw(text) {
  const t = String(text ?? '').trim().replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(t);
  if (!m) return null;
  const v = BigInt(m[1]) * 1_000_000n + BigInt((m[2] || '').padEnd(6, '0'));
  return v > 0n ? v : null;
}

const u64 = (v) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return b;
};
/** 8-byte discriminator, optional bytes the SDK puts between it and the amount, then the amount as u64 LE. */
const withAmount = (disc, amount, mid = []) => {
  const d = hex(disc);
  const out = new Uint8Array(d.length + mid.length + 8);
  out.set(d);
  out.set(mid, d.length);
  out.set(u64(amount), d.length + mid.length);
  return out;
};

async function pda(program, seeds) {
  return (await getProgramDerivedAddress({ programAddress: program, seeds }))[0];
}
const ataOf = (owner, mint) => pda(ATA, [enc.encode(address(owner)), enc.encode(TOKEN), enc.encode(address(mint))]);

/** The wallet's trader account (pda index 0, subaccount 0). */
export const traderOf = (wallet) => pda(PHOENIX, ['trader', enc.encode(address(wallet)), new Uint8Array([0]), new Uint8Array([0])]);

/** Accounts every instruction below needs. `keys` is Phoenix's /v1/view/exchange/keys reply. */
async function accounts(wallet, keys) {
  const need = ['globalConfig', 'canonicalMint', 'globalVault', 'perpAssetMap', 'withdrawQueue'];
  for (const k of need) if (typeof keys?.[k] !== 'string') throw new Error(`Phoenix's exchange keys have no ${k}.`);
  const gti = keys.globalTraderIndex?.[0];
  const atb = keys.activeTraderBuffer?.[0];
  if (typeof gti !== 'string' || typeof atb !== 'string') throw new Error("Phoenix's exchange keys have no trader index or trader buffer.");
  const [emberState, emberVault, phoenixUsd, usdcAta, trader] = await Promise.all([
    pda(EMBER, [enc.encode(PHOENIX), 'state']),
    pda(EMBER, [enc.encode(PHOENIX), 'vault']),
    ataOf(wallet, keys.canonicalMint),
    ataOf(wallet, USDC),
    traderOf(wallet),
  ]);
  return { ...keys, gti, atb, emberState, emberVault, phoenixUsd, usdcAta, trader };
}

const createAta = (payer, ata, owner, mint) => ({
  programAddress: ATA,
  accounts: [ws(payer), w(ata), ro(owner), ro(mint), ro(SYSTEM), ro(TOKEN)],
  data: Uint8Array.of(1), // CreateIdempotent
});

// Ember's withdraw carries one extra byte (1) before the amount in the SDK's output; its meaning is not documented there.
const ember = (wallet, a, disc, amount, mid) => ({
  programAddress: EMBER,
  accounts: [rs(wallet), ro(a.emberState), ro(USDC), w(a.canonicalMint), w(a.usdcAta), w(a.phoenixUsd), w(a.emberVault), ro(TOKEN)],
  data: withAmount(disc, amount, mid),
});

/** Instructions that move `amount` (raw USDC, bigint) from the wallet into its Phoenix account. */
export async function buildDeposit({ wallet, amount, keys }) {
  const a = await accounts(wallet, keys);
  return [
    createAta(wallet, a.phoenixUsd, wallet, a.canonicalMint),
    ember(wallet, a, DISC.emberDeposit, amount),
    {
      programAddress: PHOENIX,
      accounts: [ro(PHOENIX), ro(LOG_AUTHORITY), w(a.globalConfig), rs(wallet), w(a.phoenixUsd), w(a.trader), w(a.globalVault), ro(TOKEN), w(a.gti), w(a.atb)],
      data: withAmount(DISC.depositFunds, amount),
    },
  ];
}

/** Instructions that move `amount` (raw USDC, bigint) from the wallet's Phoenix account back to its wallet. */
export async function buildWithdraw({ wallet, amount, keys }) {
  const a = await accounts(wallet, keys);
  const approve = {
    programAddress: TOKEN,
    accounts: [w(a.phoenixUsd), ro(a.emberState), rs(wallet)],
    data: Uint8Array.from([4, ...u64(amount)]), // SPL Token Approve
  };
  return [
    createAta(wallet, a.phoenixUsd, wallet, a.canonicalMint),
    approve,
    createAta(wallet, a.usdcAta, wallet, USDC),
    {
      programAddress: PHOENIX,
      accounts: [ro(PHOENIX), ro(LOG_AUTHORITY), w(a.globalConfig), rs(wallet), w(a.trader), w(a.perpAssetMap), w(a.globalVault), w(a.phoenixUsd), ro(TOKEN), w(a.gti), w(a.atb), w(a.withdrawQueue)],
      data: withAmount(DISC.withdrawFunds, amount),
    },
    ember(wallet, a, DISC.emberWithdraw, amount, [1]),
  ];
}
