#!/usr/bin/env bash
# Runs the LiteSVM tests against mainnet clones (see fixtures.sh).
set -e
source ~/.cargo/env
cd ~/stoptest/vita
rm -rf tests && cp -r "/mnt/d/my projects/hackhathon/vita-solana/program/tests" .
cp "/mnt/d/my projects/hackhathon/vita-solana/program/Cargo.toml" .
export VITA_FIXTURES=~/stoptest/vita-fixtures
export VITA_SO=~/stoptest/vita/target/deploy/vita.so
cargo test --tests -- --nocapture --test-threads=1 ${1:+$1} 2>&1 | grep -vE "^\s+Compiling|^\s+\||^\s+=|^\s*$|-->|^warning: unused" | tail -${TAIL:-120}
