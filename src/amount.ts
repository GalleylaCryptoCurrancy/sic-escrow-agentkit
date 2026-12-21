/** Exact USDC amount handling: decimal string <-> integer base units (6dp).
 * No floats anywhere. Rejects exponents, signs, and >6 decimal places. */
export const USDC_DECIMALS = 6;

export function parseUsdcToBaseUnits(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(value.trim())) {
    throw new Error(
      `invalid USDC amount "${value}": use a plain decimal with at most 6 decimal places, e.g. "25" or "24.875"`,
    );
  }
  const [whole, frac = ""] = value.trim().split(".");
  const base = BigInt(whole) * 10n ** BigInt(USDC_DECIMALS) + BigInt(frac.padEnd(USDC_DECIMALS, "0") || "0");
  if (base <= 0n) throw new Error(`invalid USDC amount "${value}": must be greater than zero`);
  return base;
}

export function formatBaseUnits(base: bigint): string {
  const neg = base < 0n;
  const abs = neg ? -base : base;
  const whole = abs / 10n ** BigInt(USDC_DECIMALS);
  const frac = (abs % 10n ** BigInt(USDC_DECIMALS)).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

/** Redact anything that looks like a private key (64 hex chars) from text. */
export function redactSecrets(text: string): string {
  return text.replace(/0x[0-9a-fA-F]{64}/g, "0x[REDACTED]").replace(/\b[0-9a-fA-F]{64}\b/g, "[REDACTED]");
}
