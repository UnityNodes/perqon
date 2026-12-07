// node --test test/
// lib/perps-collateral.js against what Phoenix's own SDK (@ellipsis-labs/rise 0.12.1) returned for the same wallet and
// amount: program, every account with its role, and the instruction data, for deposit and withdraw.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AccountRole } from '@solana/kit';
import * as C from '../src/lib/perps-collateral.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/phoenix-collateral.json', import.meta.url), 'utf8'));
const ROLE = { [AccountRole.READONLY]: 'r', [AccountRole.WRITABLE]: 'w', [AccountRole.READONLY_SIGNER]: 'rs', [AccountRole.WRITABLE_SIGNER]: 'ws' };
const shape = (ixs) => ixs.map((ix) => ({ program: ix.programAddress, data: Buffer.from(ix.data).toString('hex'), accounts: ix.accounts.map((a) => [a.address, ROLE[a.role]]) }));

for (const c of fx.cases) {
  test(`deposit of ${c.amount} for ${c.wallet.slice(0, 6)} equals the SDK's instructions`, async () => {
    assert.deepEqual(shape(await C.buildDeposit({ wallet: c.wallet, amount: BigInt(c.amount), keys: fx.keys })), c.deposit);
  });
  test(`withdraw of ${c.amount} for ${c.wallet.slice(0, 6)} equals the SDK's instructions`, async () => {
    assert.deepEqual(shape(await C.buildWithdraw({ wallet: c.wallet, amount: BigInt(c.amount), keys: fx.keys })), c.withdraw);
  });
}

test('toRaw: positive amounts with up to 6 decimals, nothing else', () => {
  assert.equal(C.toRaw('12.5'), 12_500_000n);
  assert.equal(C.toRaw('0.000001'), 1n);
  assert.equal(C.toRaw(' 1,000 '), 1_000_000_000n);
  for (const bad of ['', '0', '0.0', '-1', '1.1234567', 'abc', '1e3', null, undefined]) assert.equal(C.toRaw(bad), null, String(bad));
});

test('keys without the trader index are refused instead of building a broken transaction', async () => {
  const { globalTraderIndex, ...rest } = fx.keys;
  await assert.rejects(() => C.buildDeposit({ wallet: fx.cases[0].wallet, amount: 1n, keys: rest }), /trader index/);
  await assert.rejects(() => C.buildDeposit({ wallet: fx.cases[0].wallet, amount: 1n, keys: {} }), /globalConfig/);
});
