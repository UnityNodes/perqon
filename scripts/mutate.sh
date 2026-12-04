#!/usr/bin/env bash
# Mutation check: breaks one rule at a time, rebuilds, and shows which tests catch it.
R=~/.local/share/solana/install/releases/stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3/solana-release/bin
source ~/.cargo/env
export PATH="$R:$PATH"
M=~/stoptest/vita-mut
run() { # file, from, to, label
  rm -rf $M/src; cp -r ~/stoptest/vita/src $M/src
  python3 - "$M/src/$1" "$2" "$3" <<'PY'
import sys
p,a,b=sys.argv[1:4]
s=open(p).read()
assert a in s, "pattern not found: "+a
open(p,'w').write(s.replace(a,b,1))
PY
  (cd $M && cargo-build-sbf --arch v3 >/tmp/mut.log 2>&1) || { echo "BUILD FAIL $4"; return; }
  cd ~/stoptest/vita
  VITA_FIXTURES=~/stoptest/vita-fixtures VITA_SO=$M/target/deploy/vita.so cargo test --tests -- --test-threads=1 2>&1 | grep -E "^test .*FAILED|test result" | sed "s/^/[$4] /"
}
mkdir -p $M/target/deploy
cp ~/stoptest/vita/Cargo.toml ~/stoptest/vita/Cargo.lock $M/
cp ~/stoptest/keys/vita-keypair.json $M/target/deploy/
run quote.rs "if &d[pk_off..pk_off + 32] != quoter.as_slice() {" "if false {" "no-quoter-check"
run trade.rs "let paid = recorded.min(actual);" "let paid = recorded;" "no-min-payout"
run pool.rs "let lj = loss.min(j);" "let lj = 0u128;" "no-junior-first"
run trade.rs "require(q.expiry_ts >= ts.saturating_add(cfg.min_tenor_s), errors::TOO_CLOSE_TO_EXPIRY)?;" "" "no-tenor"
run trade.rs "require(&q.wallet == user.key(), errors::WRONG_WALLET)?;" "" "no-wallet"
run pool.rs "require(pl.open_positions == 0, errors::ROLL_NOT_READY)?;" "" "roll-open"
run pool.rs "vault_usdc >= pl.claimable_usdc as u128 + w_usdc + pl.junior_claimable as u128 + jw," "true," "roll-claims-beyond-usdc"
run trade.rs "check_key(mint, &pos.mint)?;" "" "no-position-market-check"
