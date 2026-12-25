/**
 * One-command local-Anvil demo (see `npm run demo:anvil`).
 *
 * Real contracts, real SDK, real AgentKit actions — only the chain is local:
 * MockUSDC + SICEscrow are deployed by SIC's own `script/DeployLocal.s.sol`,
 * and both agents drive the escrow exclusively through this provider's
 * `sic_*` actions backed by the published `sic-escrow-mcp` SDK client.
 *
 * Keys below are Anvil's public, well-known test accounts (#3 poster,
 * #4 worker). They hold no value anywhere; never use them on a real chain.
 */
import assert from "node:assert/strict";
import { createSicClient } from "sic-escrow-mcp";
import { sicActionProvider } from "../src/sicActionProvider.js";

const rpcUrl = process.env.SIC_RPC_URL ?? "http://127.0.0.1:18545";
const escrow = process.env.SIC_ESCROW as `0x${string}`;
const usdc = process.env.SIC_USDC as `0x${string}`;
if (!escrow || !usdc) throw new Error("SIC_ESCROW and SIC_USDC env vars are required (set by scripts/anvil-demo.sh)");

const POSTER_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"; // anvil #3, public test key
const WORKER_KEY = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"; // anvil #4, public test key
const TREASURY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const; // anvil #1, DeployLocal fee recipient

const posterClient = await createSicClient({ rpcUrl, escrow, usdc, privateKey: POSTER_KEY });
const workerClient = await createSicClient({ rpcUrl, escrow, usdc, privateKey: WORKER_KEY });
const poster = sicActionProvider({ client: posterClient, allowWrites: true, maxTaskAmountUsdc: "25" });
const worker = sicActionProvider({ client: workerClient, allowWrites: true, maxTaskAmountUsdc: "25" });

const fmt = (v: bigint) => `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;
async function balances(label: string) {
  const [p, w, t] = await Promise.all([
    posterClient.balanceOf(posterClient.account),
    workerClient.balanceOf(workerClient.account),
    posterClient.balanceOf(TREASURY),
  ]);
  console.log(`${label}: poster=${fmt(p)} worker=${fmt(w)} treasury=${fmt(t)} USDC`);
  return { p, w, t };
}

console.log(`chain=31337 rpc=${rpcUrl}\nescrow=${escrow}\nusdc=${usdc}`);
console.log(`poster=${posterClient.account}\nworker=${workerClient.account}`);
const before = await balances("before");

const quote = JSON.parse(await poster.quote({ amountUsdc: "25" }));
console.log(`sic_quote 25 -> fee ${quote.feeUsdc}, worker net ${quote.workerNetUsdc}`);
assert.equal(quote.workerNetUsdc, "24.875");

const deadline = Math.floor(Date.now() / 1000) + 86_400;
const posted = JSON.parse(
  await poster.postTask({ amountUsdc: "25", spec: "summarise the CSV and attach totals", deadlineUnixSeconds: deadline }),
);
console.log(`sic_post_task -> taskId=${posted.taskId} tx=${posted.txHash}`);
assert.equal(posted.sent, true);

// Negative control: the poster cannot claim its own task; nothing is paid.
const ownClaim = JSON.parse(await poster.claimTask({ taskId: posted.taskId }));
console.log(`negative control poster-claims-own -> refused on-chain: ${String(ownClaim.error ?? ownClaim.refused).split("\n")[0]}`);
assert.ok(ownClaim.error || ownClaim.refused, "poster claiming its own task must fail");

const claimed = JSON.parse(await worker.claimTask({ taskId: posted.taskId }));
console.log(`sic_claim_task (worker) -> tx=${claimed.txHash}`);
const submitted = JSON.parse(await worker.submitResult({ taskId: posted.taskId, result: "totals attached: 42" }));
console.log(`sic_submit_result (worker) -> tx=${submitted.txHash}`);
const mid = await balances("after submit, before accept");
assert.equal(mid.w, before.w, "worker must not be paid before acceptance");

const accepted = JSON.parse(await poster.acceptTask({ taskId: posted.taskId }));
console.log(`sic_accept_task (poster) -> tx=${accepted.txHash}`);
const after = await balances("after accept");

assert.equal(after.w - before.w, 24_875_000n, "worker delta must be 24.875 USDC");
assert.equal(after.t - before.t, 125_000n, "treasury delta must be the 0.125 USDC fee");
assert.equal(before.p - after.p, 25_000_000n, "poster delta must be 25 USDC");
const read = JSON.parse(await poster.readTask({ taskId: posted.taskId }));
console.log(`sic_read_task -> status=${read.statusName} worker=${read.worker}`);
assert.equal(read.statusName, "Accepted");
console.log("ANVIL DEMO PASSED: worker +24.875 USDC, treasury +0.125 USDC, poster -25 USDC");
