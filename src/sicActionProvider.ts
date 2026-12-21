import { ActionProvider, CreateAction, type Network, type WalletProvider } from "@coinbase/agentkit";
import { z } from "zod";
import { formatBaseUnits, parseUsdcToBaseUnits, redactSecrets } from "./amount.js";
import type { Address, SicClientLike, SicReaderLike } from "./sic-client-like.js";

export const BASE_MAINNET_CHAIN_ID = 8453;

export interface SicActionProviderConfig {
  /** Reader for read actions; a full client also enables write actions. */
  client: SicReaderLike | SicClientLike;
  /** Writes are OFF by default: write actions return a dry-run description. */
  allowWrites?: boolean;
  /** Base mainnet writes are refused unless this is true (or SIC_MAINNET=true). */
  allowMainnet?: boolean;
  /** Per-task spend cap in USDC, decimal string. Default "5". */
  maxTaskAmountUsdc?: string;
}

const QuoteSchema = z.object({
  amountUsdc: z.string().describe('Task amount in USDC as a plain decimal string, e.g. "25" or "24.875"'),
});
const ListSchema = z.object({
  status: z.string().optional().describe('Optional status filter, e.g. "Open"'),
});
const ReadTaskSchema = z.object({
  taskId: z.string().describe("Task id as a decimal integer string"),
});
const PostSchema = z.object({
  amountUsdc: z.string().describe('Task amount in USDC as a plain decimal string, e.g. "5"'),
  spec: z.string().min(1).describe("Task specification text; hashed on-chain by the SDK"),
  deadlineUnixSeconds: z.number().int().positive().describe("Deadline as unix seconds"),
  worker: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional()
    .describe("Optional worker address for atomic post-and-assign"),
});
const TaskIdSchema = z.object({
  taskId: z.string().describe("Task id as a decimal integer string"),
});
const SubmitSchema = z.object({
  taskId: z.string().describe("Task id as a decimal integer string"),
  result: z.string().min(1).describe("Result text; hashed on-chain by the SDK"),
});

function taskId(value: string): bigint {
  if (!/^\d+$/.test(value)) throw new Error(`invalid taskId "${value}": decimal integer string required`);
  return BigInt(value);
}

function json(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}

/**
 * Coinbase AgentKit action provider for SIC (USDC task escrow on Base).
 * Safe by default: read actions always on; write actions dry-run unless
 * `allowWrites` is set, and Base mainnet writes additionally require
 * `allowMainnet` / SIC_MAINNET=true. Private keys are never handled here —
 * signing stays inside the injected sic-escrow-mcp client.
 */
export class SicActionProvider extends ActionProvider<WalletProvider> {
  private readonly client: SicReaderLike | SicClientLike;
  private readonly allowWrites: boolean;
  private readonly allowMainnet: boolean;
  private readonly maxTaskAmount: bigint;

  constructor(config: SicActionProviderConfig) {
    super("sic-escrow", []);
    this.client = config.client;
    this.allowWrites = config.allowWrites ?? false;
    this.allowMainnet = config.allowMainnet ?? process.env.SIC_MAINNET === "true";
    this.maxTaskAmount = parseUsdcToBaseUnits(config.maxTaskAmountUsdc ?? "5");
  }

  supportsNetwork = (network: Network): boolean => {
    const chainId = Number(network.chainId ?? NaN);
    if (chainId === BASE_MAINNET_CHAIN_ID) return this.allowMainnet;
    // Base Sepolia + local Anvil ids used by the SIC SDK.
    return [84532, 31337, 1337].includes(chainId) || network.networkId?.startsWith("base") === true;
  };

  private writeGate(action: string, detail: Record<string, unknown>): string | null {
    if (!this.allowWrites) {
      return json({ dryRun: true, action, sent: false, detail, hint: "set allowWrites: true to execute" });
    }
    if (this.client.chainId === BASE_MAINNET_CHAIN_ID && !this.allowMainnet) {
      return json({
        dryRun: false,
        action,
        sent: false,
        refused: "Base mainnet writes require allowMainnet: true or SIC_MAINNET=true",
        detail,
      });
    }
    if (!("postTask" in this.client)) {
      return json({ dryRun: false, action, sent: false, refused: "configured client is read-only", detail });
    }
    return null;
  }

  private async guard(fn: () => Promise<string>): Promise<string> {
    try {
      return await fn();
    } catch (err) {
      return json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  }

  @CreateAction({
    name: "sic_quote",
    description:
      "Quote the SIC protocol fee and worker net for a task amount in USDC. Read-only. " +
      'Example: amountUsdc "25" returns fee 0.125 and workerNet 24.875 at the current 0.50% fee.',
    schema: QuoteSchema,
  })
  async quote(args: z.infer<typeof QuoteSchema>): Promise<string> {
    return this.guard(async () => {
      const amount = parseUsdcToBaseUnits(args.amountUsdc);
      const { fee, workerNet } = await this.client.quoteFee(amount);
      return json({
        amountUsdc: formatBaseUnits(amount),
        feeUsdc: formatBaseUnits(fee),
        workerNetUsdc: formatBaseUnits(workerNet),
        amountBaseUnits: amount,
        feeBaseUnits: fee,
        workerNetBaseUnits: workerNet,
      });
    });
  }

  @CreateAction({
    name: "sic_list_tasks",
    description: "List SIC escrow tasks, optionally filtered by status name. Read-only.",
    schema: ListSchema,
  })
  async listTasks(args: z.infer<typeof ListSchema>): Promise<string> {
    return this.guard(async () => {
      const tasks = await this.client.listTasks();
      const filtered = args.status ? tasks.filter((t) => t.statusName === args.status) : tasks;
      return json(
        filtered.map((t) => ({
          id: t.id,
          poster: t.poster,
          worker: t.worker,
          amountUsdc: formatBaseUnits(t.amount),
          status: t.statusName,
          deadline: t.deadline,
        })),
      );
    });
  }

  @CreateAction({
    name: "sic_read_task",
    description: "Read one SIC escrow task by id. Read-only.",
    schema: ReadTaskSchema,
  })
  async readTask(args: z.infer<typeof ReadTaskSchema>): Promise<string> {
    return this.guard(async () => {
      const t = await this.client.readTask(taskId(args.taskId));
      return json({ ...t, amountUsdc: formatBaseUnits(t.amount) });
    });
  }

  @CreateAction({
    name: "sic_post_task",
    description:
      "Post (and optionally assign) a SIC task funded in USDC. Write action: dry-runs unless writes are " +
      "explicitly enabled, refuses Base mainnet without SIC_MAINNET=true, and enforces the per-task spend cap.",
    schema: PostSchema,
  })
  async postTask(args: z.infer<typeof PostSchema>): Promise<string> {
    return this.guard(async () => {
      const amount = parseUsdcToBaseUnits(args.amountUsdc);
      if (amount > this.maxTaskAmount) {
        return json({
          sent: false,
          refused: `amount ${formatBaseUnits(amount)} USDC exceeds per-task cap ${formatBaseUnits(this.maxTaskAmount)} USDC`,
        });
      }
      const detail = {
        amountUsdc: formatBaseUnits(amount),
        amountBaseUnits: amount,
        spec: args.spec,
        deadlineUnixSeconds: args.deadlineUnixSeconds,
        worker: args.worker ?? null,
        chainId: this.client.chainId,
      };
      const gated = this.writeGate("sic_post_task", detail);
      if (gated) return gated;
      const client = this.client as SicClientLike;
      const res = args.worker
        ? await client.postAndAssign(amount, BigInt(args.deadlineUnixSeconds), args.spec, args.worker as Address)
        : await client.postTask(amount, BigInt(args.deadlineUnixSeconds), args.spec);
      return json({ sent: true, taskId: res.taskId, txHash: res.hash });
    });
  }

  @CreateAction({
    name: "sic_claim_task",
    description: "Claim an open SIC task as the worker. Write action, same safety gates as sic_post_task.",
    schema: TaskIdSchema,
  })
  async claimTask(args: z.infer<typeof TaskIdSchema>): Promise<string> {
    return this.guard(async () => {
      const id = taskId(args.taskId);
      const gated = this.writeGate("sic_claim_task", { taskId: id, chainId: this.client.chainId });
      if (gated) return gated;
      const res = await (this.client as SicClientLike).claimTask(id);
      return json({ sent: true, taskId: id, txHash: res.hash });
    });
  }

  @CreateAction({
    name: "sic_submit_result",
    description: "Submit a result for a claimed SIC task. Write action, same safety gates as sic_post_task.",
    schema: SubmitSchema,
  })
  async submitResult(args: z.infer<typeof SubmitSchema>): Promise<string> {
    return this.guard(async () => {
      const id = taskId(args.taskId);
      const gated = this.writeGate("sic_submit_result", { taskId: id, result: args.result, chainId: this.client.chainId });
      if (gated) return gated;
      const res = await (this.client as SicClientLike).submitResult(id, args.result);
      return json({ sent: true, taskId: id, txHash: res.hash });
    });
  }

  @CreateAction({
    name: "sic_accept_task",
    description: "Accept a submitted SIC task and release payment to the worker. Write action, same safety gates.",
    schema: TaskIdSchema,
  })
  async acceptTask(args: z.infer<typeof TaskIdSchema>): Promise<string> {
    return this.guard(async () => {
      const id = taskId(args.taskId);
      const gated = this.writeGate("sic_accept_task", { taskId: id, chainId: this.client.chainId });
      if (gated) return gated;
      const res = await (this.client as SicClientLike).acceptTask(id);
      return json({ sent: true, taskId: id, txHash: res.hash });
    });
  }

  @CreateAction({
    name: "sic_refund_task",
    description: "Refund a SIC task back to the poster where the escrow rules allow it. Write action, same safety gates.",
    schema: TaskIdSchema,
  })
  async refundTask(args: z.infer<typeof TaskIdSchema>): Promise<string> {
    return this.guard(async () => {
      const id = taskId(args.taskId);
      const gated = this.writeGate("sic_refund_task", { taskId: id, chainId: this.client.chainId });
      if (gated) return gated;
      const res = await (this.client as SicClientLike).refundTask(id);
      return json({ sent: true, taskId: id, txHash: res.hash });
    });
  }
}

export const sicActionProvider = (config: SicActionProviderConfig): SicActionProvider =>
  new SicActionProvider(config);
