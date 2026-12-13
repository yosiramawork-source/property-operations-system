/**
 * The arithmetic rule for a priced document (S2 design §6.1, S4 design §6
 * check 9), moved from S2 for S4 (ADR-0017 item 5): subtotal + tax = total,
 * subtotal without tax = total, lines add up to the subtotal (or the total
 * when there is none), and quantity × unit price = line amount. Integers in
 * minor units only.
 */
import { lineProductMatches } from './money.ts';

export type ArithmeticLine = { quantity: string | null; unitPriceMinor: number | null; amountMinor: number | null };

export type ArithmeticInput = {
  subtotalMinor: number | null;
  taxMinor: number | null;
  totalMinor: number | null;
  lines: readonly ArithmeticLine[];
};

/** `null` when there is no total to check; otherwise what is wrong and what could not be checked. */
export function checkArithmetic(input: ArithmeticInput): { problems: string[]; skipped: string[] } | null {
  const { subtotalMinor: subtotal, taxMinor: tax, totalMinor: total } = input;
  if (total === null) return null;
  const problems: string[] = [];
  const skipped: string[] = [];
  if (total <= 0) problems.push('total must be more than 0');
  if (subtotal !== null && tax !== null && subtotal + tax !== total) {
    problems.push(`subtotal ${subtotal} + tax ${tax} = ${subtotal + tax}, not total ${total}`);
  }
  if (subtotal !== null && tax === null && subtotal !== total) {
    problems.push(`subtotal ${subtotal} without tax is not total ${total}`);
  }
  if (input.lines.length > 0) {
    if (input.lines.every((line) => line.amountMinor !== null)) {
      const sum = input.lines.reduce((acc, line) => acc + line.amountMinor!, 0);
      const expected = subtotal ?? total;
      if (sum !== expected) problems.push(`lines add up to ${sum}, not ${subtotal !== null ? 'subtotal' : 'total'} ${expected}`);
    } else {
      skipped.push('line sum (a line has no amount)');
    }
    input.lines.forEach((line, index) => {
      if (line.quantity === null || line.unitPriceMinor === null || line.amountMinor === null) return;
      const matches = lineProductMatches(line.quantity, line.unitPriceMinor, line.amountMinor);
      if (matches === false) problems.push(`line ${index + 1}: ${line.quantity} x ${line.unitPriceMinor} is not ${line.amountMinor}`);
    });
  }
  return { problems, skipped };
}
