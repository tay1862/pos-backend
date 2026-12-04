import { decimalToMicros, microsToDecimal } from "./decimal";

export function prorate(amount: string, part: string, total: string) {
  // Exact integer ratio, rounded down; the final eligible line receives the residual.
  return microsToDecimal(decimalToMicros(amount) * decimalToMicros(part) / decimalToMicros(total));
}

export function percentDiscount(gross: string, percent: string) {
  const denominator = decimalToMicros("100");
  return microsToDecimal((decimalToMicros(gross) * decimalToMicros(percent) + denominator / 2n) / denominator);
}
