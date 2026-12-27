import { describe, expect, it } from "vitest";
import type { ItemId, Rating } from "../src/index.js";
import {
  createSeparationConvergenceEstimator,
  estimateComparisons,
  estimateConvergence,
  estimateTopPrecision,
  presets,
  RankingSession,
  ValidationError,
} from "../src/index.js";
import { event, makeState, neutralRating } from "./helpers.js";

const estimator = createSeparationConvergenceEstimator();

function separatedRatings(items: ItemId[], comparisons = 2): Record<ItemId, Rating> {
  const ratings: Record<ItemId, Rating> = {};
  const step = 10;
  const middle = (items.length - 1) / 2;
  for (const [index, item] of items.entries()) {
    ratings[item] = neutralRating((middle - index) * step, 1, comparisons);
  }
  return ratings;
}

describe("SeparationConvergenceEstimator", () => {
  it("handles zero or one active item as trivially converged", () => {
    for (const items of [[], ["a"]]) {
      const status = estimator.estimate(makeState({ items }));
      expect(status).toEqual({
        progress: 1,
        isConverged: true,
        confidence: 1,
        normalizedConfidence: 1,
        estimatedRemaining: 0,
        resolvedAdjacentPairs: 0,
        totalAdjacentPairs: 0,
      });
    }
  });

  it("reports initial uncertainty and remaining work", () => {
    const status = estimator.estimate(makeState({ items: ["a", "b", "c"] }));
    expect(status.totalAdjacentPairs).toBe(2);
    expect(status.resolvedAdjacentPairs).toBe(0);
    expect(status.isConverged).toBe(false);
    expect(status.progress).toBe(0);
    expect(status.confidence).toBeCloseTo(0.5, 12);
    expect(status.estimatedRemaining).toBeGreaterThan(0);
  });

  it("converges when adjacent pairs separate and coverage is met", () => {
    const items = ["a", "b", "c", "d"];
    const status = estimator.estimate(
      makeState({ items, ratingOverrides: separatedRatings(items) }),
    );
    expect(status.totalAdjacentPairs).toBe(3);
    expect(status.resolvedAdjacentPairs).toBe(3);
    expect(status.isConverged).toBe(true);
    expect(status.progress).toBe(1);
    expect(status.confidence).toBeGreaterThan(0.75);
    expect(status.estimatedRemaining).toBe(0);
  });

  it("enforces the minimum coverage floor", () => {
    const items = ["a", "b", "c"];
    const underCovered = makeState({
      items,
      ratingOverrides: separatedRatings(items, 1),
    });
    const status = estimator.estimate(underCovered);
    expect(status.resolvedAdjacentPairs).toBe(2);
    expect(status.isConverged).toBe(false);
    expect(status.progress).toBeCloseTo(0.5, 12);
    expect(status.estimatedRemaining).toBeGreaterThan(0);

    const zeroFloor = makeState({
      items,
      ratingOverrides: separatedRatings(items, 0),
      config: { convergence: { minComparisonsPerItem: 0 } },
    });
    expect(estimator.estimate(zeroFloor).isConverged).toBe(true);
  });

  it("omits cross-bucket boundaries in strict mode", () => {
    const items = ["s1", "s2", "a1", "a2"];
    const state = makeState({
      items,
      buckets: { s1: "S", s2: "S", a1: "A", a2: "A" },
      config: { bucketing: { mode: "strict" } },
      ratingOverrides: {
        s1: neutralRating(10, 1, 2),
        s2: neutralRating(0, 1, 2),
        a1: neutralRating(100, 1, 2),
        a2: neutralRating(90, 1, 2),
      },
    });
    const status = estimator.estimate(state);
    expect(status.totalAdjacentPairs).toBe(2);
    expect(status.resolvedAdjacentPairs).toBe(2);
    expect(status.isConverged).toBe(true);

    const softState = makeState({
      items,
      ratingOverrides: {
        a1: neutralRating(100, 1, 2),
        a2: neutralRating(90, 1, 2),
        s1: neutralRating(10, 1, 2),
        s2: neutralRating(0, 1, 2),
      },
    });
    expect(estimator.estimate(softState).totalAdjacentPairs).toBe(3);
  });

  it("resolves an adjacent pair explicitly rated as a tie", () => {
    const items = ["a", "b"];
    const tied = makeState({
      items,
      ratingOverrides: { a: neutralRating(25, 5, 2), b: neutralRating(25, 5, 2) },
      history: [event("e1", "b", "a", "tie")],
    });
    const status = estimator.estimate(tied);
    expect(status.totalAdjacentPairs).toBe(1);
    expect(status.resolvedAdjacentPairs).toBe(1);
    expect(status.confidence).toBeCloseTo(0.5, 12);
    expect(status.isConverged).toBe(true);
    expect(status.progress).toBe(1);
    expect(status.estimatedRemaining).toBe(0);
  });

  it("resolves skipped adjacent pairs regardless of order", () => {
    const items = ["a", "b"];
    const skipped = makeState({
      items,
      ratingOverrides: { a: neutralRating(25, 5, 2), b: neutralRating(25, 5, 2) },
      skippedPairs: [["b", "a"]],
    });
    expect(estimator.estimate(skipped).isConverged).toBe(true);
  });

  it("does not mark a tied pair converged before coverage is met", () => {
    const items = ["a", "b"];
    const tied = makeState({
      items,
      ratingOverrides: { a: neutralRating(25, 5, 1), b: neutralRating(25, 5, 1) },
      history: [event("e1", "a", "b", "tie")],
    });
    const status = estimator.estimate(tied);
    expect(status.resolvedAdjacentPairs).toBe(1);
    expect(status.isConverged).toBe(false);
    expect(status.progress).toBeLessThan(1);
    expect(status.estimatedRemaining).toBeGreaterThan(0);
  });

  it("exposes a pure convenience wrapper", () => {
    const state = makeState({ items: ["a", "b"], ratingOverrides: separatedRatings(["a", "b"]) });
    expect(estimateConvergence(state)).toEqual(estimator.estimate(state));
  });

  it("computes normalizedConfidence across 0-comparison, partial, capped, and converged states", () => {
    // 0 comparisons with >= 2 items is 0 even when bucket priors separate ratings.
    const bucketedSession = new RankingSession({
      items: ["a", "b", "c"],
      buckets: { a: "S", b: "B", c: "D" },
    });
    const initial = bucketedSession.getConvergence();
    expect(initial.isConverged).toBe(false);
    expect(initial.confidence).toBeGreaterThan(0.5);
    expect(initial.normalizedConfidence).toBe(0);

    // High confidence before coverage is met is capped strictly below 1.
    const underCovered = makeState({
      items: ["a", "b", "c"],
      ratingOverrides: separatedRatings(["a", "b", "c"], 1),
    });
    const underCoveredStatus = estimator.estimate(underCovered);
    expect(underCoveredStatus.isConverged).toBe(false);
    expect(underCoveredStatus.confidence).toBeGreaterThan(0.8);
    expect(underCoveredStatus.normalizedConfidence).toBeGreaterThan(0.9);
    expect(underCoveredStatus.normalizedConfidence).toBeLessThan(1);

    // Partial confidence scales linearly between 0.5 and targetConfidence (0.8).
    const partial = makeState({
      items: ["a", "b"],
      ratingOverrides: {
        a: neutralRating(27, 3, 1),
        b: neutralRating(25, 3, 1),
      },
      history: [event("e1", "a", "b", "a_slight")],
    });
    const partialStatus = estimator.estimate(partial);
    expect(partialStatus.isConverged).toBe(false);
    const expectedNormalized = Math.min(0.99, (partialStatus.confidence - 0.5) / (0.8 - 0.5));
    expect(partialStatus.normalizedConfidence).toBeCloseTo(expectedNormalized, 12);

    // Converged state always reports normalizedConfidence = 1, even for all-tied sessions.
    const tiedConverged = makeState({
      items: ["a", "b"],
      ratingOverrides: { a: neutralRating(25, 5, 2), b: neutralRating(25, 5, 2) },
      history: [event("e1", "a", "b", "tie")],
    });
    const tiedStatus = estimator.estimate(tiedConverged);
    expect(tiedStatus.isConverged).toBe(true);
    expect(tiedStatus.confidence).toBeCloseTo(0.5, 12);
    expect(tiedStatus.normalizedConfidence).toBe(1);

    // Guard against targetConfidence <= 0.5 without NaN/Infinity.
    const lowTarget = makeState({
      items: ["a", "b"],
      config: { convergence: { targetConfidence: 0.5 } },
      ratingOverrides: { a: neutralRating(26, 5, 1), b: neutralRating(25, 5, 1) },
      history: [event("e1", "a", "b", "a_slight")],
    });
    const lowTargetStatus = estimator.estimate(lowTarget);
    expect(Number.isFinite(lowTargetStatus.normalizedConfidence)).toBe(true);
    expect(lowTargetStatus.normalizedConfidence).toBeLessThan(1);
  });
});

describe("estimateTopPrecision", () => {
  it("handles 0-comparison edge cases and small scopes", () => {
    const empty = new RankingSession();
    expect(empty.getTopPrecision(10)).toEqual({
      scope: 0,
      settledPrefixCount: 0,
      settledPairs: 0,
      totalPairs: 0,
      confidence: 1,
      normalizedConfidence: 1,
      ambiguousPairs: [],
    });

    const single = new RankingSession({ items: ["a"] });
    expect(single.getTopPrecision(5)).toEqual({
      scope: 1,
      settledPrefixCount: 1,
      settledPairs: 0,
      totalPairs: 0,
      confidence: 1,
      normalizedConfidence: 1,
      ambiguousPairs: [],
    });

    const fresh = new RankingSession({ items: ["a", "b", "c", "d"] });
    const status = fresh.getTopPrecision(3);
    expect(status.scope).toBe(3);
    expect(status.settledPrefixCount).toBe(0);
    expect(status.settledPairs).toBe(0);
    expect(status.totalPairs).toBe(2);
    expect(status.confidence).toBeCloseTo(0.5, 12);
    expect(status.normalizedConfidence).toBe(0);
    expect(status.ambiguousPairs).toHaveLength(2);
    expect(status.ambiguousPairs[0]).toMatchObject({ rankA: 1, rankB: 2, a: "a", b: "b" });
    expect(status.ambiguousPairs[1]).toMatchObject({ rankA: 2, rankB: 3, a: "b", b: "c" });

    expect(fresh.getTopPrecision(1)).toEqual({
      scope: 1,
      settledPrefixCount: 1,
      settledPairs: 0,
      totalPairs: 0,
      confidence: 1,
      normalizedConfidence: 1,
      ambiguousPairs: [],
    });

    // Omitting k covers all active items; invalid k throws ValidationError.
    expect(fresh.getTopPrecision().scope).toBe(4);
    expect(() => fresh.getTopPrecision(0)).toThrow(ValidationError);
    expect(() => fresh.getTopPrecision(-2)).toThrow(ValidationError);
    expect(() => fresh.getTopPrecision(1.5)).toThrow(ValidationError);
  });

  it("tracks settledPrefixCount, sorts ambiguousPairs by lowest winProbability, and respects coverage", () => {
    const state = makeState({
      items: ["a", "b", "c", "d", "e"],
      ratingOverrides: {
        a: neutralRating(45, 1, 2),
        b: neutralRating(30, 1, 2), // a vs b: well separated & covered -> settled
        c: neutralRating(29, 1, 2), // b vs c: close -> ambiguous
        d: neutralRating(15, 1, 2), // c vs d: well separated & covered -> settled
        e: neutralRating(14.5, 1, 2), // d vs e: very close -> lowest winProbability
      },
      history: [event("e1", "a", "b", "a_lot")],
    });

    const full = estimateTopPrecision(state);
    expect(full.scope).toBe(5);
    expect(full.totalPairs).toBe(4);
    expect(full.settledPairs).toBe(2);
    expect(full.settledPrefixCount).toBe(1);
    expect(full.ambiguousPairs.map((pair) => [pair.a, pair.b])).toEqual([
      ["d", "e"],
      ["b", "c"],
    ]);
    expect(full.ambiguousPairs[0]?.rankA).toBe(4);
    expect(full.ambiguousPairs[0]?.rankB).toBe(5);
    expect(full.ambiguousPairs[0]?.winProbability).toBeLessThan(
      full.ambiguousPairs[1]?.winProbability ?? 1,
    );
    expect(full.normalizedConfidence).toBeLessThan(1);

    // Top 2 is fully settled even though the full list is not.
    const top2 = estimateTopPrecision(state, 2);
    expect(top2.scope).toBe(2);
    expect(top2.settledPrefixCount).toBe(2);
    expect(top2.settledPairs).toBe(1);
    expect(top2.ambiguousPairs).toEqual([]);
    expect(top2.normalizedConfidence).toBe(1);

    // High separation without minComparisonsPerItem is NOT settled.
    const underCovered = makeState({
      items: ["a", "b"],
      ratingOverrides: {
        a: neutralRating(50, 1, 2),
        b: neutralRating(10, 1, 1),
      },
      history: [event("e1", "a", "b", "a_lot")],
    });
    const underStatus = estimateTopPrecision(underCovered, 2);
    expect(underStatus.settledPairs).toBe(0);
    expect(underStatus.settledPrefixCount).toBe(0);
    expect(underStatus.ambiguousPairs).toHaveLength(1);
  });

  it("treats tied, skipped, and strict cross-bucket pairs as settled", () => {
    const state = makeState({
      items: ["a", "b", "c", "d"],
      ratingOverrides: {
        a: neutralRating(25, 4, 1),
        b: neutralRating(25, 4, 1),
        c: neutralRating(25, 4, 1),
        d: neutralRating(25, 4, 1),
      },
      config: { choices: { even: { scoreA: 0.5, weight: 0.8 } } },
      history: [event("e1", "b", "a", "even")],
      skippedPairs: [["c", "b"]],
    });

    const status = estimateTopPrecision(state, 4);
    expect(status.settledPairs).toBe(2);
    expect(status.settledPrefixCount).toBe(2);
    expect(status.ambiguousPairs.map((pair) => [pair.a, pair.b])).toEqual([["c", "d"]]);

    const strictState = makeState({
      items: ["s1", "a1"],
      buckets: { s1: "S", a1: "A" },
      config: { bucketing: { mode: "strict" } },
      ratingOverrides: {
        s1: neutralRating(25, 4, 0),
        a1: neutralRating(25, 4, 0),
      },
    });
    const strictStatus = estimateTopPrecision(strictState, 2);
    expect(strictStatus.settledPairs).toBe(1);
    expect(strictStatus.settledPrefixCount).toBe(2);
    expect(strictStatus.ambiguousPairs).toEqual([]);
  });
});

describe("estimateComparisons", () => {
  it("matches fresh session estimatedRemaining for various item counts and configs", () => {
    expect(estimateComparisons(0)).toBe(0);
    expect(estimateComparisons(1)).toBe(0);

    for (const count of [2, 5, 12, 30]) {
      const items = Array.from({ length: count }, (_, i) => `item-${i}`);
      for (const config of [
        undefined,
        presets.balanced,
        presets.quickAlbum,
        presets.largePlaylist,
        { convergence: { separationThreshold: 0.5, minComparisonsPerItem: 0 } },
        { convergence: { targetConfidence: 0.9, minComparisonsPerItem: 3 } },
      ]) {
        const session =
          config === undefined
            ? new RankingSession({ items })
            : new RankingSession({ items, config });
        const expected = session.getConvergence().estimatedRemaining;
        expect(estimateComparisons(count, config)).toBe(expected);
      }
    }

    expect(() => estimateComparisons(-1)).toThrow(ValidationError);
    expect(() => estimateComparisons(2.5)).toThrow(ValidationError);
    expect(() => estimateComparisons(Number.NaN)).toThrow(ValidationError);
  });

  it("rounds confidence steps robustly against floating-point error", () => {
    expect(estimateComparisons(30, presets.balanced)).toBe(204);
    expect(estimateComparisons(30)).toBe(204);
    expect(estimateComparisons(30, presets.strictTierList)).toBe(204);
    expect(estimateComparisons(30, presets.quickAlbum)).toBe(233);
    expect(estimateComparisons(30, presets.largePlaylist)).toBe(189);

    const cases: [number, number][] = [
      [0.55, 1],
      [0.6, 2],
      [0.65, 3],
      [0.7, 4],
      [0.75, 5],
      [0.8, 6],
      [0.85, 7],
      [0.9, 8],
      [0.95, 9],
      [1, 10],
    ];
    for (const [targetConfidence, steps] of cases) {
      expect(
        estimateComparisons(3, {
          convergence: {
            separationThreshold: 0.51,
            targetConfidence,
            minComparisonsPerItem: 0,
          },
        }),
      ).toBe(2 * steps);
    }

    const items = Array.from({ length: 30 }, (_, index) => `player-${index}`);
    const session = new RankingSession({ items, config: presets.balanced });
    expect(session.getConvergence().estimatedRemaining).toBe(204);
  });
});
