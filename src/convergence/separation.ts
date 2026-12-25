import type { EngineState } from "../matchmaking/types.js";
import { compareIds, pairKey } from "../pairs.js";
import type { ConvergenceStatus, ItemId } from "../types.js";
import type { ConvergenceEstimator } from "./types.js";

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function activeIdsInRankOrder(state: EngineState, excluded: ReadonlySet<ItemId>): ItemId[] {
  const active = state.items.filter((id) => !excluded.has(id) && state.ratings[id] !== undefined);
  const strict = state.config.bucketing.mode === "strict";
  const bucketOrder = state.config.bucketing.bucketOrder;
  const bucketIndex = new Map<string, number>();
  for (const [index, bucket] of bucketOrder.entries()) {
    bucketIndex.set(bucket, index);
  }

  return active.sort((a, b) => {
    if (strict) {
      const bucketA = state.buckets[a] ?? null;
      const bucketB = state.buckets[b] ?? null;
      const rankA =
        bucketA === null ? bucketOrder.length : (bucketIndex.get(bucketA) ?? bucketOrder.length);
      const rankB =
        bucketB === null ? bucketOrder.length : (bucketIndex.get(bucketB) ?? bucketOrder.length);
      if (rankA !== rankB) {
        return rankA - rankB;
      }
    }
    const ratingA = state.ratings[a];
    const ratingB = state.ratings[b];
    const muA = ratingA?.mu ?? Number.NEGATIVE_INFINITY;
    const muB = ratingB?.mu ?? Number.NEGATIVE_INFINITY;
    if (muA !== muB) {
      return muB - muA;
    }
    return compareIds(a, b);
  });
}

function emptyConvergence(): ConvergenceStatus {
  return {
    progress: 1,
    isConverged: true,
    confidence: 1,
    estimatedRemaining: 0,
    resolvedAdjacentPairs: 0,
    totalAdjacentPairs: 0,
  };
}

/** Pairwise-separation convergence estimator with coverage and tie/skip resolution. */
export class SeparationConvergenceEstimator implements ConvergenceEstimator {
  estimate(state: EngineState): ConvergenceStatus {
    const excluded = new Set(state.excluded);
    const ranked = activeIdsInRankOrder(state, excluded);
    if (ranked.length < 2) {
      return emptyConvergence();
    }

    const config = state.config;
    const strict = config.bucketing.mode === "strict";
    const tiePairs = new Set<string>();
    const skippedPairs = new Set<string>();
    for (const [first, second] of state.skippedPairs) {
      skippedPairs.add(pairKey(first, second));
    }
    for (const event of state.history) {
      if (event.choice === "tie" || config.choices[event.choice]?.scoreA === 0.5) {
        tiePairs.add(pairKey(event.a, event.b));
      }
    }

    let totalAdjacentPairs = 0;
    let resolvedAdjacentPairs = 0;
    let confidenceSum = 0;
    let unresolvedQuestions = 0;

    for (let i = 0; i < ranked.length - 1; i += 1) {
      const top = ranked[i];
      const bottom = ranked[i + 1];
      if (top === undefined || bottom === undefined) {
        continue;
      }
      if (strict && (state.buckets[top] ?? null) !== (state.buckets[bottom] ?? null)) {
        continue;
      }
      const topRating = state.ratings[top];
      const bottomRating = state.ratings[bottom];
      if (topRating === undefined || bottomRating === undefined) {
        continue;
      }

      totalAdjacentPairs += 1;
      const probability = clamp01(state.ratingModel.winProbability(topRating, bottomRating));
      confidenceSum += probability;

      const key = pairKey(top, bottom);
      const explicitlyResolved = tiePairs.has(key) || skippedPairs.has(key);
      const resolved = explicitlyResolved || probability >= config.convergence.separationThreshold;
      if (resolved) {
        resolvedAdjacentPairs += 1;
      } else {
        const gapToTarget = Math.max(0.01, config.convergence.targetConfidence - probability);
        unresolvedQuestions += Math.max(1, Math.ceil(gapToTarget / 0.05));
      }
    }

    const comparisons = ranked.map((id) => state.ratings[id]?.comparisons ?? 0);
    const minimumComparisons = config.convergence.minComparisonsPerItem;
    const coverageRatio =
      minimumComparisons === 0
        ? 1
        : comparisons.reduce((sum, count) => sum + Math.min(1, count / minimumComparisons), 0) /
          ranked.length;
    const coverageMet = comparisons.every((count) => count >= minimumComparisons);

    const adjacentProgress =
      totalAdjacentPairs === 0 ? 1 : resolvedAdjacentPairs / totalAdjacentPairs;
    const progress = clamp01(Math.min(adjacentProgress, coverageRatio));
    const isConverged =
      (totalAdjacentPairs === 0 || resolvedAdjacentPairs === totalAdjacentPairs) && coverageMet;
    const confidence = totalAdjacentPairs === 0 ? 1 : clamp01(confidenceSum / totalAdjacentPairs);

    let estimatedRemaining = 0;
    if (!isConverged) {
      const missingComparisons = comparisons.reduce(
        (sum, count) => sum + Math.max(0, minimumComparisons - count),
        0,
      );
      const coverageQuestions = Math.ceil(missingComparisons / 2);
      estimatedRemaining = Math.max(1, unresolvedQuestions + coverageQuestions);
    }

    return {
      progress,
      isConverged,
      confidence,
      estimatedRemaining,
      resolvedAdjacentPairs,
      totalAdjacentPairs,
    };
  }
}

/** Pure convenience wrapper around the default convergence estimator. */
export function estimateConvergence(state: EngineState): ConvergenceStatus {
  return new SeparationConvergenceEstimator().estimate(state);
}

/** Convenience factory for the default convergence estimator. */
export function createSeparationConvergenceEstimator(): SeparationConvergenceEstimator {
  return new SeparationConvergenceEstimator();
}
