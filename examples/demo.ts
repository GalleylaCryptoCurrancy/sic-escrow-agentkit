/**
 * Offline two-agent demo through the AgentKit actions (no chain, no keys).
 * Poster agent posts a 25 USDC task, worker agent claims + submits,
 * poster accepts, worker is paid 24.875 and the fee recipient 0.125.
 * Run: npm run demo
 */
import assert from "node:assert/strict";
import { sicActionProvider } from "../src/sicActionProvider.js";
import { formatBaseUnits } from "../src/amount.js";
import type { Address } from "../src/sic-client-like.js";
import { FakeEscrow } from "./fake-escrow.js";

const poster = "0x1111111111111111111111111111111111111111" as Address;
const worker = "0x2222222222222222222222222222222222222222" as Address;

const escrow = new FakeEscrow(31337);
escrow.fund(poster, 100_000_000n); // 100 USDC in base units

const posterAgent = sicActionProvider({
  client: escrow.clientFor(poster),
  allowWrites: true,
  maxTaskAmountUsdc: "25",
});
const workerAgent = sicActionProvider({
  client: escrow.clientFor(worker),
  allowWrites: true,
  maxTaskAmountUsdc: "25",
});

console.log("Offline demo: in-memory SicClient-shaped client, simulated hashes, no chain writes.");
const step = (label: string, out: string) => console.log(`\n== ${label}\n${out}`);

step("poster quotes 25 USDC", await posterAgent.quote({ amountUsdc: "25" }));
const posted = await posterAgent.postTask({
  amountUsdc: "25",
  spec: "Summarise the attached CSV and return the column totals",
  deadlineUnixSeconds: Math.floor(Date.now() / 1000) + 86_400,
});
step("poster posts task", posted);
const taskId = JSON.parse(posted).taskId as string;

step("worker lists open tasks", await workerAgent.listTasks({ status: "Open" }));
step("worker claims", await workerAgent.claimTask({ taskId }));
step("worker submits", await workerAgent.submitResult({ taskId, result: "totals: revenue=1200, costs=450" }));
step("poster accepts", await posterAgent.acceptTask({ taskId }));

console.log("\n== final balances (USDC)");
console.log(`poster       ${formatBaseUnits(escrow.balanceOf(poster))}`);
console.log(`worker       ${formatBaseUnits(escrow.balanceOf(worker))}`);
console.log(`feeRecipient ${formatBaseUnits(escrow.balanceOf(escrow.feeRecipient))}`);

assert.equal(escrow.balanceOf(worker), 24_875_000n, "worker must receive 24.875 USDC");
assert.equal(escrow.balanceOf(escrow.feeRecipient), 125_000n, "fee recipient must receive 0.125 USDC");
assert.equal(escrow.balanceOf(poster), 75_000_000n, "poster must be down exactly 25 USDC");
console.log("\nDEMO PASSED: worker +24.875 USDC, fee +0.125 USDC, poster -25 USDC");
