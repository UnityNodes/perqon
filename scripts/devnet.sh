#!/usr/bin/env bash
# Deploys (or upgrades) the program on DEVNET only. Run inside WSL after scripts/build.sh. Never touches mainnet.
#   bash scripts/devnet.sh            deploy or upgrade the binary built by scripts/build.sh
#   bash scripts/devnet.sh status     what is deployed and what the keys hold
# Keys stay outside the repo: ~/stoptest/devnet-keys/{admin,faucet,quoter,operator,alice,bob}.json (admin = upgrade authority)
# and the program id keypair ~/stoptest/keys/vita-keypair.json.
set -euo pipefail
R=~/.local/share/solana/install/releases/stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3/solana-release/bin
export PATH="$R:$PATH"
URL=${DEVNET_RPC:-https://api.devnet.solana.com}
case "$URL" in *devnet*) ;; *) echo "DEVNET_RPC must be a devnet URL, got $URL"; exit 1;; esac
K=~/stoptest/devnet-keys
SO=~/stoptest/vita/target/deploy/vita.so
PID=$(solana-keygen pubkey ~/stoptest/keys/vita-keypair.json)
ADMIN=$(solana-keygen pubkey $K/admin.json)

if [ "${1:-}" = "status" ]; then
  solana program show "$PID" --url "$URL" || true
  for n in admin faucet quoter operator alice bob; do echo "$n $(solana-keygen pubkey $K/$n.json) $(solana balance "$(solana-keygen pubkey $K/$n.json)" --url "$URL")"; done
  exit 0
fi

SIZE=$(stat -c %s "$SO")
FLAGS=$(readelf -h "$SO" | grep Flags | awk '{print $2}')
[ "$FLAGS" = "0x3" ] || { echo "binary is not SBPF v3 (ELF flags $FLAGS): run scripts/build.sh first, devnet refuses v0-v2 deployments"; exit 1; }
BAL=$(solana balance "$ADMIN" --url "$URL" | awk '{print $1}')
echo "program $PID, binary $SIZE bytes (SBPF v3), admin $ADMIN has $BAL SOL on $URL"
awk -v b="$BAL" 'BEGIN { exit !(b >= 0.8) }' || { echo "admin needs about 0.8 SOL for the first deploy (buffer + program data at peak); request it at https://faucet.solana.com"; exit 1; }

# --max-len = the exact size: the program data account (and its rent deposit) is sized to the binary; `solana program extend` grows it later
solana program deploy "$SO" --program-id ~/stoptest/keys/vita-keypair.json --keypair "$K/admin.json" \
  --upgrade-authority "$K/admin.json" --max-len "$SIZE" --url "$URL"
solana program show "$PID" --url "$URL"
