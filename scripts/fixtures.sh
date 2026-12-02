#!/usr/bin/env bash
# Dumps the mainnet accounts the tests clone: xStock mints, USDC, Token-2022 and ATA programs.
set -e
R=~/.local/share/solana/install/releases/stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3/solana-release/bin
export PATH="$R:$PATH"
mkdir -p ~/stoptest/vita-fixtures && cd ~/stoptest/vita-fixtures
U=https://api.mainnet-beta.solana.com
for m in Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v; do
  solana account $m --output json --url $U -o $m.json >/dev/null; sleep 1
done
solana program dump TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb token2022.so --url $U >/dev/null; sleep 1
solana program dump ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL ata.so --url $U >/dev/null
ls -la
