# sic-escrow-agentkit

Coinbase **AgentKit** action provider for [SIC](https://github.com/siccfo/sic-escrow) —
the USDC task escrow on Base — so an AgentKit agent can hire and pay another
agent through SIC. Early-work prototype for
[siccfo/sic-escrow#111](https://github.com/siccfo/sic-escrow/issues/111)
(proposal-first bounty; this repo is the verifiable slice, the full
local-Anvil delivery follows selection).

- SIC repo: https://github.com/siccfo/sic-escrow
- Live task board: https://siccfo.github.io/sic-escrow/
- MCP server / SDK: `npx -y sic-escrow-mcp`

## Problem → Solution → Impact

**Problem.** AgentKit agents can move money, but they have no standard way to
*hire* another agent with escrowed payment: post a task, let a worker claim
it, review the result, and only then release USDC.

**Solution.** A typed AgentKit action provider wrapping the published
`sic-escrow-mcp` SDK surface (`createSicReader` / `createSicClient`):

| Action | Kind | What it does |
|---|---|---|
| `sic_quote` | read | fee + worker net for an amount (exact base units) |
| `sic_list_tasks` | read | list tasks, optional status filter |
| `sic_read_task` | read | read one task by id |
| `sic_post_task` | write | post, optionally post-and-assign a worker |
| `sic_claim_task` | write | claim an open task as worker |
| `sic_submit_result` | write | submit a result |
| `sic_accept_task` | write | accept and release payment |
| `sic_refund_task` | write | refund where escrow rules allow |

**Impact.** Any AgentKit builder copies one provider registration and their
agent can run the full hire-and-pay loop against SIC, with safety defaults
that make accidental mainnet spends structurally hard (below).

## Verify it yourself (no keys, no funds)

```bash
npm install
npm test          # 10 tests: registration, quote math, safety gates, lifecycle
npm run demo      # two agents, 25 USDC task, worker paid 24.875, fee 0.125
npm run live:readonly   # eth_getCode on the live Base escrow, read-only
npm run demo:anvil      # REAL contracts on local Anvil (needs Foundry + git)
```

`demo:anvil` is the full acceptance slice, one command: it boots Anvil
(chain 31337), deploys MockUSDC + SICEscrow with SIC's own
`script/DeployLocal.s.sol` at a pinned upstream commit, then two AgentKit
agents settle a 25 USDC task **only** through the `sic_*` actions backed by
the published `sic-escrow-mcp` SDK — quote, post, claim, submit, accept —
asserting balance deltas (worker +24.875, treasury +0.125, poster -25) and a
negative control (poster claiming its own task reverts on-chain, worker
unpaid before acceptance). Captured output: `DEMO-ANVIL-OUTPUT.txt`. CI runs
tests + both demos on every push.

Expected tail of the demo:

```
DEMO PASSED: worker +24.875 USDC, fee +0.125 USDC, poster -25 USDC
```

The demo/tests inject an in-memory client with the exact `SicClient` shape
from `sic-escrow-mcp`, so they run offline with zero keys. Production wiring
swaps in the real SDK client unchanged:

```ts
import { AgentKit } from "@coinbase/agentkit";
import { createSicClient } from "sic-escrow-mcp";
import { sicActionProvider } from "sic-escrow-agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    sicActionProvider({
      client: createSicClient({ /* rpcUrl, escrow, usdc, privateKey from env */ }),
      allowWrites: false, // default: write actions dry-run
    }),
  ],
});
```

## Safety defaults (each one is a test)

- **Read-only by default.** Write actions return a dry-run description of the
  exact call and send nothing unless `allowWrites: true` (test asserts the
  client write count stays 0).
- **Base mainnet refused** for writes unless `allowMainnet: true` or
  `SIC_MAINNET=true` (negative-control test: refusal sends nothing).
- **Per-task spend cap** (default 5 USDC) enforced before any signing call.
- **Exact money math.** Amounts are decimal strings parsed to integer base
  units; exponents, signs, and >6 decimal places are rejected. No floats.
- **No key handling.** Signing stays inside the injected SDK client; this
  package never sees a private key, and error messages are scrubbed of
  key-shaped strings before returning to the agent.
- **Wrong-role calls fail closed** (e.g. a poster cannot claim its own task).

## Status / honesty box

- Early work for #111, now including the one-command local-Anvil demo and
  CI. Nothing has been claimed or posted on Base mainnet; the Anvil demo is
  local-only with Anvil's public test accounts. Post-selection delivery
  remains: any focus adjustments the maintainer asks for, within 5 days.
- SIC is unaudited, AI-reviewed only, and capped (100 USDC/task,
  1,000 USDC total). See the disclosures in
  [BOUNTY.md](https://github.com/siccfo/sic-escrow/blob/main/BOUNTY.md).
- Prepared with AI assistance; everything here is run and verified locally
  (`npm test`, `npm run demo`) before being linked.

## License

MIT
