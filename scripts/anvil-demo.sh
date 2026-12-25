#!/usr/bin/env bash
# One-command local-Anvil demo: boots Anvil, deploys MockUSDC + SICEscrow
# with SIC's own DeployLocal flow (pinned upstream commit), then runs two
# AgentKit agents through the sic_* actions. Local chain only (31337);
# nothing touches Base mainnet and no real funds or keys are involved.
# Prerequisites: git, node >= 20, Foundry (anvil + forge) on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."

SIC_REPO="https://github.com/siccfo/sic-escrow.git"
SIC_PIN="834b12def092c0008672f57defca35391e0a1e04"
CACHE=".cache/sic-escrow"
RPC="http://127.0.0.1:18545"

command -v anvil >/dev/null || { echo "anvil not found: install Foundry (https://getfoundry.sh)"; exit 1; }
command -v forge >/dev/null || { echo "forge not found: install Foundry (https://getfoundry.sh)"; exit 1; }

if [ ! -d "$CACHE/.git" ]; then
  git clone --quiet "$SIC_REPO" "$CACHE"
fi
git -C "$CACHE" fetch --quiet origin "$SIC_PIN" 2>/dev/null || true
git -C "$CACHE" checkout --quiet "$SIC_PIN"
if [ ! -d "$CACHE/lib/forge-std" ]; then
  (cd "$CACHE" && forge install foundry-rs/forge-std --no-git >/dev/null)
fi
if [ ! -d "$CACHE/lib/openzeppelin-contracts" ]; then
  (cd "$CACHE" && forge install OpenZeppelin/openzeppelin-contracts --no-git >/dev/null)
fi

anvil --port 18545 --silent &
ANVIL_PID=$!
trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do
  curl -sf -X POST "$RPC" -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' >/dev/null && break
  sleep 0.2
done

# Anvil account #0 public test key (deployer only, local chain).
DEPLOY_OUT=$(cd "$CACHE" && PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  forge script script/DeployLocal.s.sol --rpc-url "$RPC" --broadcast 2>&1)
echo "$DEPLOY_OUT" | grep -E '^  (USDC|ESCROW|FEE_RECIPIENT|POSTER) ' || true
export SIC_USDC=$(echo "$DEPLOY_OUT" | awk '$1=="USDC"{print $2}')
export SIC_ESCROW=$(echo "$DEPLOY_OUT" | awk '$1=="ESCROW"{print $2}')
[ -n "$SIC_USDC" ] && [ -n "$SIC_ESCROW" ] || { echo "$DEPLOY_OUT"; echo "deploy parse failed"; exit 1; }

npm run build --silent
SIC_RPC_URL="$RPC" node dist/examples/anvil-demo.js
