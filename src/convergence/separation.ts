import { resolveConfig } from "../config.js";
import { ValidationError } from "../errors.js";
import type { EngineState } from "../matchmaking/types.js";
import { compareIds, pairKey } from "../pairs.js";
import type {
  AmbiguousPair,
  ConvergenceStatus,
  DeepPartial,
  ItemId,
  RankingConfig,
  TopPrecisionStatus,
} from "../types.js";
import type { ConvergenceEstimator } from "./types.js";

const UNCONVERGED_CONFIDENCE_CAP = 0.99;
const CONFIDENCE_STEP = 0.05;
const CEIL_EPSILON = 1e-9;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Round up a confidence gap to whole 0.05 steps without double-counting
 * values such as 0.3 / 0.05 that evaluate slightly above an integer.
 */
function ceilConfidenceSteps(value: number): number {
  return Math.ceil(value / CONFIDENCE_STEP - CEIL_EPSILON);
}

function normalizeConfidence(
  confidence: number,
  targetConfidence: number,
  isConverged: boolean,
  hasComparisons: boolean,
): number {
  if (isConverged) {
    return 1;
  }
  if (!hasComparisons) {
    return 0;
  }
  const span = targetConfidence - 0.5;
  const raw =
    span <= 0 ? (confidence >= targetConfidence ? 1 : 0) : clamp01((confidence - 0.5) / span);
  return Math.min(UNCONVERGED_CONFIDENCE_CAP, raw);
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
    normalizedConfidence: 1,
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
        unresolvedQuestions += Math.max(1, ceilConfidenceSteps(gapToTarget));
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
    const hasComparisons = state.history.length > 0 || comparisons.some((count) => count > 0);
    const normalizedConfidence = normalizeConfidence(
      confidence,
      config.convergence.targetConfidence,
      isConverged,
      hasComparisons,
    );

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
      normalizedConfidence,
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

/** Compute top-K precision, settled prefix, and unresolved adjacent pairs for an engine state. */
export function estimateTopPrecision(
  state: EngineState,
  k?: number,
  convergenceStatus?: ConvergenceStatus,
): TopPrecisionStatus {
  if (k !== undefined && (typeof k !== "number" || !Number.isInteger(k) || k < 1)) {
    throw new ValidationError("k must be an integer >= 1");
  }

  const excluded = new Set(state.excluded);
  const ranked = activeIdsInRankOrder(state, excluded);
  const scope = k === undefined ? ranked.length : Math.min(k, ranked.length);
  if (scope < 2) {
    return {
      scope,
      settledPrefixCount: scope,
      settledPairs: 0,
      totalPairs: 0,
      confidence: 1,
      normalizedConfidence: 1,
      ambiguousPairs: [],
    };
  }

  const config = state.config;
  const convergence = convergenceStatus ?? estimateConvergence(state);
  const strict = config.bucketing.mode === "strict";
  const { separationThreshold, targetConfidence, minComparisonsPerItem } = config.convergence;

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

  const topItems = ranked.slice(0, scope);
  const totalPairs = scope - 1;
  let settledPairs = 0;
  let settledPrefixCount = 0;
  let prefixIntact = true;
  let confidenceSum = 0;
  const ambiguousPairs: AmbiguousPair[] = [];

  for (let i = 0; i < totalPairs; i += 1) {
    const a = topItems[i];
    const b = topItems[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    const ratingA = state.ratings[a];
    const ratingB = state.ratings[b];
    if (ratingA === undefined || ratingB === undefined) {
      continue;
    }

    const winProbability = clamp01(state.ratingModel.winProbability(ratingA, ratingB));
    confidenceSum += winProbability;

    const key = pairKey(a, b);
    const strictBoundary = strict && (state.buckets[a] ?? null) !== (state.buckets[b] ?? null);
    const explicitlyResolved = tiePairs.has(key) || skippedPairs.has(key);
    const bothCovered =
      ratingA.comparisons >= minComparisonsPerItem && ratingB.comparisons >= minComparisonsPerItem;
    const settled =
      convergence.isConverged ||
      strictBoundary ||
      explicitlyResolved ||
      (bothCovered && winProbability >= separationThreshold);

    if (settled) {
      settledPairs += 1;
      if (prefixIntact) {
        settledPrefixCount += 1;
      }
    } else {
      prefixIntact = false;
      ambiguousPairs.push({
        rankA: i + 1,
        rankB: i + 2,
        a,
        b,
        winProbability,
      });
    }
  }

  if (prefixIntact) {
    settledPrefixCount = scope;
  }

  ambiguousPairs.sort((left, right) => {
    if (left.winProbability !== right.winProbability) {
      return left.winProbability - right.winProbability;
    }
    return left.rankA - right.rankA;
  });

  const confidence = clamp01(confidenceSum / totalPairs);
  const topSettled = convergence.isConverged || settledPairs === totalPairs;
  const hasComparisons =
    state.history.length > 0 || topItems.some((id) => (state.ratings[id]?.comparisons ?? 0) > 0);
  const normalizedConfidence = normalizeConfidence(
    confidence,
    targetConfidence,
    topSettled,
    hasComparisons,
  );

  return {
    scope,
    settledPrefixCount,
    settledPairs,
    totalPairs,
    confidence,
    normalizedConfidence,
    ambiguousPairs,
  };
}

/**
 * Pure pre-session estimate of expected comparisons needed to converge
 * an unbucketed session of `itemCount` items under the given config.
 */
export function estimateComparisons(
  itemCount: number,
  config?: DeepPartial<RankingConfig>,
): number {
  if (typeof itemCount !== "number" || !Number.isInteger(itemCount) || itemCount < 0) {
    throw new ValidationError("itemCount must be a non-negative integer");
  }
  const resolved = resolveConfig(config);
  if (itemCount < 2) {
    return 0;
  }
  const { separationThreshold, targetConfidence, minComparisonsPerItem } = resolved.convergence;
  const unresolvedPerPair =
    0.5 >= separationThreshold
      ? 0
      : Math.max(1, ceilConfidenceSteps(Math.max(0.01, targetConfidence - 0.5)));
  const unresolvedQuestions = (itemCount - 1) * unresolvedPerPair;
  if (unresolvedQuestions === 0 && minComparisonsPerItem === 0) {
    return 0;
  }
  const coverageQuestions = Math.ceil((itemCount * minComparisonsPerItem) / 2);
  return Math.max(1, unresolvedQuestions + coverageQuestions);
}
