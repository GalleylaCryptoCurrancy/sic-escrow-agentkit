import { createHash } from "node:crypto";
import type { Address, Hex, SicClientLike, TaskViewLike } from "../src/sic-client-like.js";

/**
 * In-memory client with the exact `sic-escrow-mcp` SicClient shape, used by
 * the offline demo/tests. It models the money movement that matters for the
 * acceptance criteria (poster funds -> escrow -> worker paid amount minus
 * the 0.50% fee, fee to the fee recipient) without touching any chain.
 * The production wiring swaps this for `createSicClient(...)` unchanged.
 */
export const FEE_BPS = 50n; // 0.50%

const hash = (s: string): Hex => `0x${createHash("sha256").update(s).digest("hex")}` as Hex;

export class FakeEscrow {
  balances = new Map<Address, bigint>();
  tasks = new Map<bigint, TaskViewLike & { spec: string; result?: string }>();
  writeCount = 0;
  private nextId = 1n;

  constructor(
    public chainId = 31337,
    public feeRecipient: Address = "0x0000000000000000000000000000000000000fee" as Address,
  ) {}

  fund(account: Address, baseUnits: bigint): void {
    this.balances.set(account, (this.balances.get(account) ?? 0n) + baseUnits);
  }
  balanceOf(account: Address): bigint {
    return this.balances.get(account) ?? 0n;
  }
  private move(from: Address, to: Address, amount: bigint): void {
    if (this.balanceOf(from) < amount) throw new Error(`insufficient balance for ${from}`);
    this.balances.set(from, this.balanceOf(from) - amount);
    this.balances.set(to, this.balanceOf(to) + amount);
  }

  clientFor(account: Address): SicClientLike {
    const escrowAddr = "0x000000000000000000000000000000000000e5c0" as Address;
    const self = this;
    return {
      chainId: this.chainId,
      escrow: escrowAddr,
      usdc: "0x0000000000000000000000000000000000000a11" as Address,
      account,
      async quoteFee(amount) {
        const fee = (amount * FEE_BPS) / 10_000n;
        return { fee, workerNet: amount - fee };
      },
      async listTasks() {
        return [...self.tasks.values()];
      },
      async readTask(taskId) {
        const t = self.tasks.get(taskId);
        if (!t) throw new Error(`task ${taskId} not found`);
        return t;
      },
      async postTask(amount, deadline, spec) {
        return this.postAndAssign(amount, deadline, spec, "0x0000000000000000000000000000000000000000" as Address);
      },
      async postAndAssign(amount, deadline, spec, worker) {
        self.writeCount++;
        if (worker === account) throw new Error("poster cannot be the worker");
        self.move(account, escrowAddr, amount);
        const id = self.nextId++;
        self.tasks.set(id, {
          id,
          poster: account,
          worker,
          amount,
          deadline,
          status: worker === "0x0000000000000000000000000000000000000000" ? 0 : 1,
          statusName: worker === "0x0000000000000000000000000000000000000000" ? "Open" : "Assigned",
          specHash: hash(spec),
          resultHash: hash(""),
          spec,
        });
        return { hash: hash(`post:${id}`), taskId: id };
      },
      async claimTask(taskId) {
        self.writeCount++;
        const t = await this.readTask(taskId) as TaskViewLike & { spec: string };
        if (t.statusName !== "Open") throw new Error(`task ${taskId} is not open`);
        if (t.poster === account) throw new Error("poster cannot claim its own task");
        t.worker = account;
        t.status = 1;
        t.statusName = "Assigned";
        return { hash: hash(`claim:${taskId}`) };
      },
      async submitResult(taskId, result) {
        self.writeCount++;
        const t = self.tasks.get(taskId);
        if (!t) throw new Error(`task ${taskId} not found`);
        if (t.worker !== account) throw new Error("only the assigned worker can submit");
        t.result = result;
        t.resultHash = hash(result);
        t.status = 2;
        t.statusName = "Submitted";
        return { hash: hash(`submit:${taskId}`) };
      },
      async acceptTask(taskId) {
        self.writeCount++;
        const t = self.tasks.get(taskId);
        if (!t) throw new Error(`task ${taskId} not found`);
        if (t.poster !== account) throw new Error("only the poster can accept");
        if (t.statusName !== "Submitted") throw new Error(`task ${taskId} is not submitted`);
        const fee = (t.amount * FEE_BPS) / 10_000n;
        self.move(escrowAddr, t.worker, t.amount - fee);
        self.move(escrowAddr, self.feeRecipient, fee);
        t.status = 3;
        t.statusName = "Accepted";
        return { hash: hash(`accept:${taskId}`) };
      },
      async refundTask(taskId) {
        self.writeCount++;
        const t = self.tasks.get(taskId);
        if (!t) throw new Error(`task ${taskId} not found`);
        if (t.poster !== account) throw new Error("only the poster can refund");
        if (t.statusName === "Accepted") throw new Error("accepted task cannot be refunded");
        self.move(escrowAddr, t.poster, t.amount);
        t.status = 4;
        t.statusName = "Refunded";
        return { hash: hash(`refund:${taskId}`) };
      },
    };
  }
}
