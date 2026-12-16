import { randomInt } from "node:crypto";

export interface SeededPrng {
  readonly seed: number;
  /** Returns a deterministic float in [0, 1). */
  next(): number;
  /** Returns a deterministic integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  /** Pure Fisher-Yates shuffle that returns a new array without mutating input. */
  shuffle<T>(items: readonly T[]): T[];
  /** Returns deterministic lowercase hex string of length `bytes * 2`. */
  hex(bytes: number): string;
}

/**
 * Normalizes an optional numeric or string seed into a non-zero unsigned 32-bit integer.
 * When omitted, draws a fresh random uint32 seed so runs can still be printed & replayed via --seed.
 */
export function normalizeSeed(seed?: number | string): number {
  if (seed === undefined) {
    return randomInt(1, 0xffffffff);
  }

  if (typeof seed === "number") {
    if (!Number.isFinite(seed)) {
      throw new Error(`Invalid numeric seed: ${String(seed)}`);
    }
    const uint = Math.trunc(seed) >>> 0;
    return uint === 0 ? 1 : uint;
  }

  const trimmed = seed.trim();
  if (trimmed.length === 0) {
    throw new Error("Seed string must not be empty.");
  }

  // If the string is a plain base-10 integer, parse directly so `--seed 42` === `seed: 42`.
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(parsed)) {
      const uint = parsed >>> 0;
      return uint === 0 ? 1 : uint;
    }
  }

  // Deterministic FNV-1a 32-bit hash for arbitrary seed strings.
  let hash = 0x811c9dc5;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

/**
 * Deterministic Mulberry32 PRNG. Pure local state, zero global side effects.
 */
export function createPrng(seed: number): SeededPrng {
  const normalized = normalizeSeed(seed);
  let state = normalized;

  function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new Error(`Invalid integer range [${min}, ${max}].`);
    }
    if (min === max) {
      return min;
    }
    const span = max - min + 1;
    return min + Math.floor(next() * span);
  }

  function shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const tmp = copy[i]!;
      copy[i] = copy[j]!;
      copy[j] = tmp;
    }
    return copy;
  }

  function hex(bytes: number): string {
    if (!Number.isInteger(bytes) || bytes <= 0) {
      throw new Error(`Invalid hex byte length: ${bytes}`);
    }
    let out = "";
    for (let i = 0; i < bytes; i++) {
      out += int(0, 255).toString(16).padStart(2, "0");
    }
    return out;
  }

  return {
    seed: normalized,
    next,
    int,
    shuffle,
    hex,
  };
}
