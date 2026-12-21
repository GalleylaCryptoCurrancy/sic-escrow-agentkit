// Read-only live check: confirms the SIC escrow contract from
// siccfo/sic-escrow#111 is deployed on Base mainnet. No key, no writes.
// Run: npm run live:readonly
const ESCROW = "0x6a156bb17046cb941b79ac7691b242163f98a472";
const RPC = process.env.BASE_RPC_URL ?? "https://mainnet.base.org";

const res = await fetch(RPC, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [ESCROW, "latest"] }),
});
const body = await res.json();
const code = body.result ?? "0x";
const bytes = (code.length - 2) / 2;
console.log(`escrow ${ESCROW}`);
console.log(`eth_getCode -> ${bytes} bytes of deployed code on Base mainnet`);
if (bytes === 0) {
  console.error("FAIL: no code at escrow address");
  process.exit(1);
}
console.log("LIVE READ-ONLY CHECK PASSED (no key loaded, no transaction sent)");
