#!/usr/bin/env bash
# Local validator with mainnet clones of the xStock mints, USDC and the mainnet
# Token-2022 / ATA programs, plus the Vita program with a local test admin as
# upgrade authority. For end-to-end checks of server + site without mainnet.
set -e
R=~/.local/share/solana/install/releases/stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3/solana-release/bin
export PATH="$R:$PATH"
mkdir -p ~/stoptest/localnet-keys
K=~/stoptest/localnet-keys
for n in admin quoter operator alice bob; do
  [ -f $K/$n.json ] || solana-keygen new --no-bip39-passphrase -s -o $K/$n.json >/dev/null
done
F=~/stoptest/vita-fixtures
# Token accounts with balances for the test wallets (built in LiteSVM, see tests/localnet_fixtures.rs).
OUT=~/stoptest/localnet-accounts
OWNERS=$(for n in admin operator alice bob; do solana-keygen pubkey $K/$n.json; done | paste -sd,)
if [ ! -f $OUT/.owners ] || [ "$(cat $OUT/.owners)" != "$OWNERS" ]; then
  rm -rf $OUT && mkdir -p $OUT
  source ~/.cargo/env
  (cd ~/stoptest/vita && rm -rf tests && cp -r "/mnt/d/my projects/hackhathon/vita-solana/program/tests" . &&    VITA_FIXTURES=$F VITA_LOCAL_OUT=$OUT VITA_LOCAL_OWNERS=$OWNERS cargo test --test localnet_fixtures -- --ignored --nocapture 2>&1 | grep -E " -> |test result")
  echo "$OWNERS" > $OUT/.owners
fi
# test-validator turns on every feature of its build. SIMD-0500 (no deploys of SBPF v0/v1/v2 programs) is still inactive on mainnet
# (checked 2026-12-05) and our program is SBPF v0, so it is switched off here: `solana program deploy` then behaves as on mainnet.
ARGS=""
for f in $OUT/*.json; do ARGS="$ARGS --account $(basename $f .json) $f"; done
for m in Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v; do
  ARGS="$ARGS --account $m $F/$m.json"
done
pkill -f solana-test-validator || true
sleep 1
nohup solana-test-validator --reset --quiet --ledger ~/stoptest/vita-ledger \
  --rpc-port 8899 \
  --deactivate-feature B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g \
  $ARGS \
  --upgradeable-program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb $F/token2022.so none \
  --upgradeable-program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL $F/ata.so none \
  --upgradeable-program CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M ~/stoptest/vita/target/deploy/vita.so $K/admin.json \
  > ~/stoptest/localnet.log 2>&1 &
for i in $(seq 1 40); do
  solana cluster-version --url http://127.0.0.1:8899 >/dev/null 2>&1 && break
  sleep 1
done
solana cluster-version --url http://127.0.0.1:8899
for n in admin operator alice bob; do
  solana airdrop 100 $(solana-keygen pubkey $K/$n.json) --url http://127.0.0.1:8899 >/dev/null
  echo "$n $(solana-keygen pubkey $K/$n.json)"
done
echo "quoter $(solana-keygen pubkey $K/quoter.json)"
