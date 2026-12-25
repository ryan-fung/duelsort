import type { ItemId } from "./types.js";

/** Lexicographic comparison for opaque item IDs. */
export function compareIds(a: ItemId, b: ItemId): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/** Order a pair canonically so unordered comparisons are stable. */
export function canonicalPair(a: ItemId, b: ItemId): [ItemId, ItemId] {
  return compareIds(a, b) <= 0 ? [a, b] : [b, a];
}

/** Injective key for an unordered item pair. */
export function pairKey(a: ItemId, b: ItemId): string {
  const [first, second] = canonicalPair(a, b);
  return JSON.stringify([first, second]);
}

/** Equality check for unordered pairs. */
export function samePair(a: ItemId, b: ItemId, c: ItemId, d: ItemId): boolean {
  return pairKey(a, b) === pairKey(c, d);
}
