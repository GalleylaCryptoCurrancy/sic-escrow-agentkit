/**
 * Structural subset of the published `sic-escrow-mcp` SDK surface
 * (`createSicReader` / `createSicClient`, types `SicReader` / `SicClient`).
 *
 * The provider depends on this interface, not on a concrete transport, so
 * production wiring is one line:
 *
 *   import { createSicClient } from "sic-escrow-mcp";
 *   const provider = sicActionProvider({ client: createSicClient({ ... }) });
 *
 * and tests/demo can inject an in-memory client with the exact same shape.
 */
export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export interface TaskViewLike {
  id: bigint;
  poster: Address;
  worker: Address;
  amount: bigint;
  deadline: bigint;
  status: number;
  statusName: string;
  specHash: Hex;
  resultHash: Hex;
}

export interface SicReaderLike {
  chainId: number;
  escrow: Address;
  usdc: Address;
  readTask: (taskId: bigint) => Promise<TaskViewLike>;
  listTasks: () => Promise<TaskViewLike[]>;
  quoteFee: (amount: bigint) => Promise<{ fee: bigint; workerNet: bigint }>;
}

export interface SicClientLike extends SicReaderLike {
  account: Address;
  postTask: (amount: bigint, deadline: bigint, spec: string) => Promise<{ hash: Hex; taskId: bigint }>;
  postAndAssign: (
    amount: bigint,
    deadline: bigint,
    spec: string,
    worker: Address,
  ) => Promise<{ hash: Hex; taskId: bigint }>;
  claimTask: (taskId: bigint) => Promise<{ hash: Hex }>;
  submitResult: (taskId: bigint, result: string) => Promise<{ hash: Hex }>;
  acceptTask: (taskId: bigint) => Promise<{ hash: Hex }>;
  refundTask: (taskId: bigint) => Promise<{ hash: Hex }>;
}
