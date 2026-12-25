import { describe, expect, it } from "vitest";
import type { ItemId, Rating } from "../src/index.js";
import { createSeparationConvergenceEstimator, estimateConvergence } from "../src/index.js";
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
});
