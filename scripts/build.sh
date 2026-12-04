#!/usr/bin/env bash
# Builds the Vita program in WSL. The program keypair lives only in ~/stoptest/keys/.
set -e
R=~/.local/share/solana/install/releases/stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3/solana-release/bin
source ~/.cargo/env
export PATH="$R:$PATH"
SRC="/mnt/d/my projects/hackhathon/vita-solana/program"
DST=~/stoptest/vita
mkdir -p "$DST/target/deploy"
rm -rf "$DST/src" "$DST/tests"
cp -r "$SRC/src" "$SRC/tests" "$SRC/Cargo.toml" "$DST/"
[ -f "$DST/Cargo.lock" ] || cp ~/stoptest/rise-public/programs/example-program/Cargo.lock "$DST/Cargo.lock"
cp ~/stoptest/keys/vita-keypair.json "$DST/target/deploy/vita-keypair.json"
cd "$DST"
# SBPF v3: devnet already refuses v0/v1/v2 deployments (SIMD-0500 active there) and mainnet will follow; v3 is active on both.
cargo-build-sbf --arch v3 > /tmp/vita_build.log 2>&1 || true
grep -nE "^(error|warning)|Stack offset|Finished" /tmp/vita_build.log | head -60
grep -nE "^error" -A14 /tmp/vita_build.log | head -160
ls -la target/deploy
