// Builds, signs and sends a transaction with a server key (the operator). Used only by the keeper.
import {
  appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createTransactionMessage, getBase64EncodedWireTransaction,
  getSignatureFromTransaction, pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, type Instruction, type KeyPairSigner, type Blockhash,
} from '@solana/kit';
import { rpcCall } from './rpc.ts';
import { PRIORITY_FEE_MICROLAMPORTS } from './config.ts';
import { computeUnitPriceIx, PROGRAM_ERRORS } from './program.ts';
import type { Ed25519Key } from './keys.ts';

export const signerFromKey = (k: Ed25519Key): Promise<KeyPairSigner> => createKeyPairSignerFromBytes(k.secret64);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Custom program error code from a transaction error object, if any. */
export function customErrorCode(err: any): number | null {
  const c = err?.InstructionError?.[1]?.Custom;
  return typeof c === 'number' ? c : null;
}
export function describeTxError(err: any): string {
  const c = customErrorCode(err);
  if (c !== null) return `${PROGRAM_ERRORS[c]?.[0] ?? 'custom'} (${c})`;
  return JSON.stringify(err);
}

/** Sends and waits for `confirmed` (up to ~60 s). Throws with the program error name on failure. */
export async function sendInstructions(signer: KeyPairSigner, ixs: Instruction[]): Promise<string> {
  const all = PRIORITY_FEE_MICROLAMPORTS > 0 ? [computeUnitPriceIx(PRIORITY_FEE_MICROLAMPORTS), ...ixs] : ixs;
  const bh = await rpcCall<any>('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: bh.value.blockhash as Blockhash, lastValidBlockHeight: BigInt(bh.value.lastValidBlockHeight) }, m),
    (m) => appendTransactionMessageInstructions(all, m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const signature = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  try {
    await rpcCall('sendTransaction', [wire, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3 }], 0);
  } catch (e: any) {
    // preflight failure: the simulation error carries the program error
    const err = e?.data?.err;
    throw new Error(err ? `simulation failed: ${describeTxError(err)}` : e.message);
  }
  for (let i = 0; i < 30; i++) {
    await sleep(2000);
    const st = await rpcCall<any>('getSignatureStatuses', [[signature]]).catch(() => null);
    const s = st?.value?.[0];
    if (s?.err) throw new Error(`transaction ${signature} failed: ${describeTxError(s.err)}`);
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return signature;
  }
  throw new Error(`transaction ${signature} not confirmed within 60 s`);
}
