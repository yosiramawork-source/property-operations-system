/**
 * Prefixed, sortable identifiers: `<prefix>_<ULID>`.
 * The ULID body is monotonic within a millisecond, so inserts made in the same
 * millisecond still sort in creation order (context/schema.md §2).
 */
import { randomInt } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LEN = 10;
const RANDOM_LEN = 16;

let lastTime = -1;
let lastRandom: string[] = [];

function encodeTime(ms: number): string {
  let out = '';
  let remaining = ms;
  for (let i = 0; i < TIME_LEN; i += 1) {
    out = CROCKFORD[remaining % 32] + out;
    remaining = Math.floor(remaining / 32);
  }
  return out;
}

function randomChars(): string[] {
  const chars: string[] = [];
  for (let i = 0; i < RANDOM_LEN; i += 1) chars.push(CROCKFORD[randomInt(0, 32)]!);
  return chars;
}

function increment(chars: string[]): void {
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const index = CROCKFORD.indexOf(chars[i]!);
    if (index < CROCKFORD.length - 1) {
      chars[i] = CROCKFORD[index + 1]!;
      return;
    }
    chars[i] = '0';
  }
}

export function ulid(now: Date = new Date()): string {
  const time = now.getTime();
  if (time === lastTime) {
    increment(lastRandom);
  } else {
    lastTime = time;
    lastRandom = randomChars();
  }
  return encodeTime(time) + lastRandom.join('');
}

export function newId(prefix: string, now: Date = new Date()): string {
  if (!prefix) throw new Error('newId requires a prefix');
  return `${prefix}_${ulid(now)}`;
}

/** Test seam: makes identifier sequences independent between test files. */
export function resetIdSequence(): void {
  lastTime = -1;
  lastRandom = [];
}
