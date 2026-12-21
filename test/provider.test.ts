import assert from "node:assert/strict";
import { test } from "node:test";
import { sicActionProvider } from "../src/sicActionProvider.js";
import { formatBaseUnits, parseUsdcToBaseUnits } from "../src/amount.js";
import type { Address } from "../src/sic-client-like.js";
import { FakeEscrow } from "../examples/fake-escrow.js";

const poster = "0x1111111111111111111111111111111111111111" as Address;
const worker = "0x2222222222222222222222222222222222222222" as Address;
const deadline = Math.floor(Date.now() / 1000) + 86_400;

function setup(chainId = 31337) {
  const escrow = new FakeEscrow(chainId);
  escrow.fund(poster, 100_000_000n);
  return escrow;
}

test("registers the 8 SIC actions with AgentKit", () => {
  const escrow = setup();
  const provider = sicActionProvider({ client: escrow.clientFor(poster) });
  const names = provider.getActions(undefined as never).map((a: { name: string }) => a.name).sort();
  assert.deepEqual(names, [
    "SicActionProvider_sic_accept_task",
    "SicActionProvider_sic_claim_task",
    "SicActionProvider_sic_list_tasks",
    "SicActionProvider_sic_post_task",
    "SicActionProvider_sic_quote",
    "SicActionProvider_sic_read_task",
    "SicActionProvider_sic_refund_task",
    "SicActionProvider_sic_submit_result",
  ]);
});

test("quote math is exact in base units (25 -> fee 0.125, net 24.875)", async () => {
  const escrow = setup();
  const provider = sicActionProvider({ client: escrow.clientFor(poster) });
  const out = JSON.parse(await provider.quote({ amountUsdc: "25" }));
  assert.equal(out.feeUsdc, "0.125");
  assert.equal(out.workerNetUsdc, "24.875");
  assert.equal(out.feeBaseUnits, "125000");
  assert.equal(out.workerNetBaseUnits, "24875000");
});

test("read-only by default: write action dry-runs and sends nothing", async () => {
  const escrow = setup();
  const provider = sicActionProvider({ client: escrow.clientFor(poster) }); // allowWrites omitted
  const out = JSON.parse(
    await provider.postTask({ amountUsdc: "5", spec: "do a thing", deadlineUnixSeconds: deadline }),
  );
  assert.equal(out.dryRun, true);
  assert.equal(out.sent, false);
  assert.equal(escrow.writeCount, 0, "negative control: no write may reach the client");
  assert.equal(escrow.balanceOf(poster), 100_000_000n);
});

test("Base mainnet writes refused without SIC_MAINNET opt-in", async () => {
  const escrow = setup(8453);
  const provider = sicActionProvider({ client: escrow.clientFor(poster), allowWrites: true, allowMainnet: false });
  const out = JSON.parse(
    await provider.postTask({ amountUsdc: "5", spec: "do a thing", deadlineUnixSeconds: deadline }),
  );
  assert.equal(out.sent, false);
  assert.match(out.refused, /mainnet/i);
  assert.equal(escrow.writeCount, 0, "negative control: mainnet refusal must send nothing");
});

test("spend cap enforced before signing; at-cap amount goes through", async () => {
  const escrow = setup();
  const provider = sicActionProvider({ client: escrow.clientFor(poster), allowWrites: true }); // cap 5
  const over = JSON.parse(
    await provider.postTask({ amountUsdc: "5.000001", spec: "too big", deadlineUnixSeconds: deadline }),
  );
  assert.equal(over.sent, false);
  assert.match(over.refused, /cap/);
  assert.equal(escrow.writeCount, 0);
  const atCap = JSON.parse(
    await provider.postTask({ amountUsdc: "5", spec: "just right", deadlineUnixSeconds: deadline }),
  );
  assert.equal(atCap.sent, true);
  assert.equal(escrow.writeCount, 1);
});

test("amount parser rejects floats-in-disguise and bad input", () => {
  for (const bad of ["1e3", "-1", "1.1234567", "", "0", "0.000000", "1,5", " 1 0", ".5"]) {
    assert.throws(() => parseUsdcToBaseUnits(bad), /invalid USDC amount/, `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(parseUsdcToBaseUnits("24.875"), 24_875_000n);
  assert.equal(parseUsdcToBaseUnits("0.000001"), 1n);
  assert.equal(formatBaseUnits(24_875_000n), "24.875");
  assert.equal(formatBaseUnits(1n), "0.000001");
});

test("full lifecycle through actions pays worker amount minus 0.50% fee", async () => {
  const escrow = setup();
  const posterAgent = sicActionProvider({ client: escrow.clientFor(poster), allowWrites: true, maxTaskAmountUsdc: "25" });
  const workerAgent = sicActionProvider({ client: escrow.clientFor(worker), allowWrites: true, maxTaskAmountUsdc: "25" });
  const posted = JSON.parse(
    await posterAgent.postTask({ amountUsdc: "25", spec: "summarise CSV", deadlineUnixSeconds: deadline }),
  );
  assert.equal(posted.sent, true);
  await workerAgent.claimTask({ taskId: posted.taskId });
  await workerAgent.submitResult({ taskId: posted.taskId, result: "totals attached" });
  const accepted = JSON.parse(await posterAgent.acceptTask({ taskId: posted.taskId }));
  assert.equal(accepted.sent, true);
  assert.equal(escrow.balanceOf(worker), 24_875_000n);
  assert.equal(escrow.balanceOf(escrow.feeRecipient), 125_000n);
  assert.equal(escrow.balanceOf(poster), 75_000_000n);
  const read = JSON.parse(await posterAgent.readTask({ taskId: posted.taskId }));
  assert.equal(read.statusName, "Accepted");
  assert.equal(read.amountUsdc, "25");
});

test("wrong-role actions fail closed (poster cannot claim own task)", async () => {
  const escrow = setup();
  const posterAgent = sicActionProvider({ client: escrow.clientFor(poster), allowWrites: true });
  const posted = JSON.parse(
    await posterAgent.postTask({ amountUsdc: "5", spec: "x", deadlineUnixSeconds: deadline }),
  );
  const claim = JSON.parse(await posterAgent.claimTask({ taskId: posted.taskId }));
  assert.match(claim.error, /cannot claim its own/);
});

test("errors never leak key-shaped material", async () => {
  const escrow = setup();
  const client = escrow.clientFor(poster);
  const leaky = {
    ...client,
    quoteFee: async () => {
      throw new Error(`boom with key 0x${"a".repeat(64)} inside`);
    },
  };
  const provider = sicActionProvider({ client: leaky });
  const out = await provider.quote({ amountUsdc: "1" });
  assert.ok(!out.includes("a".repeat(64)), "private-key-shaped string must be redacted");
  assert.match(out, /REDACTED/);
});

test("supportsNetwork: local/Sepolia yes, mainnet only with opt-in", () => {
  const escrow = setup();
  const locked = sicActionProvider({ client: escrow.clientFor(poster) });
  assert.equal(locked.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" } as never), false);
  assert.equal(locked.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia", chainId: "84532" } as never), true);
  const open = sicActionProvider({ client: escrow.clientFor(poster), allowMainnet: true });
  assert.equal(open.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" } as never), true);
});
