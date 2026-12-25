import { canonicalPair, compareIds, pairKey } from "../pairs.js";
import { Rng } from "../rng.js";
import type { ItemId, Rating } from "../types.js";
import type { EngineState, Matchmaker, PairScoreBreakdown, PairSelection } from "./types.js";

const EXHAUSTIVE_LIMIT = 200;

function bucketOf(state: EngineState, id: ItemId): string | null {
  return state.buckets[id] ?? null;
}

function deriveCallSeed(state: EngineState): number {
  let hash = (state.seed >>> 0) ^ 0x9e3779b9;
  hash = Math.imul(hash ^ (state.history.length + 0x85ebca6b), 0xc2b2ae35) >>> 0;
  hash = Math.imul(hash ^ (state.skippedPairs.length + 0x27d4eb2f), 0x165667b1) >>> 0;
  return hash >>> 0;
}

function shuffle<T>(values: T[], rng: Rng): void {
  for (let i = values.length - 1; i > 0; i -= 1) {
    const j = rng.nextInt(i + 1);
    const temporary = values[i];
    values[i] = values[j] as T;
    values[j] = temporary as T;
  }
}

function focusSetFor(
  state: EngineState,
  active: readonly ItemId[],
  ratings: Readonly<Record<ItemId, Rating>>,
): ReadonlySet<ItemId> | null {
  const { focusTopK, focusBoundaryWindow } = state.config.matchmaking;
  if (focusTopK === null) {
    return null;
  }

  const bucketOrder = state.config.bucketing.bucketOrder;
  const bucketIndex = new Map<string, number>();
  for (const [index, bucket] of bucketOrder.entries()) {
    bucketIndex.set(bucket, index);
  }
  const strict = state.config.bucketing.mode === "strict";

  const ordered = [...active].sort((a, b) => {
    if (strict) {
      const bucketA = bucketOf(state, a);
      const bucketB = bucketOf(state, b);
      const rankA =
        bucketA === null ? bucketOrder.length : (bucketIndex.get(bucketA) ?? bucketOrder.length);
      const rankB =
        bucketB === null ? bucketOrder.length : (bucketIndex.get(bucketB) ?? bucketOrder.length);
      if (rankA !== rankB) {
        return rankA - rankB;
      }
    }
    const ratingA = ratings[a];
    const ratingB = ratings[b];
    const muA = ratingA?.mu ?? Number.NEGATIVE_INFINITY;
    const muB = ratingB?.mu ?? Number.NEGATIVE_INFINITY;
    if (muA !== muB) {
      return muB - muA;
    }
    return compareIds(a, b);
  });

  const limit = focusTopK + focusBoundaryWindow;
  return new Set(ordered.slice(0, limit));
}

type CandidatePair = readonly [ItemId, ItemId];

function generateCandidates(
  state: EngineState,
  active: readonly ItemId[],
  ratings: Readonly<Record<ItemId, Rating>>,
): CandidatePair[] {
  const sortedActive = [...active].sort(compareIds);

  if (sortedActive.length <= EXHAUSTIVE_LIMIT) {
    const candidates: CandidatePair[] = [];
    for (let i = 0; i < sortedActive.length; i += 1) {
      const a = sortedActive[i];
      if (a === undefined) {
        continue;
      }
      for (let j = i + 1; j < sortedActive.length; j += 1) {
        const b = sortedActive[j];
        if (b !== undefined) {
          candidates.push([a, b]);
        }
      }
    }
    return candidates;
  }

  const strict = state.config.bucketing.mode === "strict";
  const groups = new Map<string | null, ItemId[]>();
  for (const id of sortedActive) {
    const key = strict ? bucketOf(state, id) : null;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [id]);
    } else {
      group.push(id);
    }
  }

  const sortedGroups = new Map<string | null, ItemId[]>();
  const indexInGroup = new Map<ItemId, { key: string | null; index: number }>();
  for (const [key, ids] of groups) {
    ids.sort((a, b) => {
      const muA = ratings[a]?.mu ?? Number.NEGATIVE_INFINITY;
      const muB = ratings[b]?.mu ?? Number.NEGATIVE_INFINITY;
      if (muA !== muB) {
        return muA - muB;
      }
      return compareIds(a, b);
    });
    sortedGroups.set(key, ids);
    for (const [index, id] of ids.entries()) {
      indexInGroup.set(id, { key, index });
    }
  }

  const candidateMap = new Map<string, CandidatePair>();
  const addCandidate = (first: ItemId, second: ItemId): void => {
    if (first === second) {
      return;
    }
    const pair = canonicalPair(first, second);
    const key = pairKey(pair[0], pair[1]);
    if (!candidateMap.has(key)) {
      candidateMap.set(key, pair);
    }
  };

  const neighborCount = state.config.matchmaking.candidateNeighborCount;
  for (const ids of sortedGroups.values()) {
    for (let i = 0; i < ids.length; i += 1) {
      const a = ids[i];
      if (a === undefined) {
        continue;
      }
      for (let offset = 1; offset <= neighborCount && i + offset < ids.length; offset += 1) {
        const b = ids[i + offset];
        if (b !== undefined) {
          addCandidate(a, b);
        }
      }
    }
  }

  const sampleSize = state.config.matchmaking.randomSampleSize;
  if (sampleSize > 0 && sortedActive.length > 1) {
    const cohortSize = Math.min(sortedActive.length, Math.max(sampleSize * 2, sampleSize + 1));
    const cohort = [...sortedActive]
      .sort((a, b) => {
        const comparisonsA = ratings[a]?.comparisons ?? 0;
        const comparisonsB = ratings[b]?.comparisons ?? 0;
        if (comparisonsA !== comparisonsB) {
          return comparisonsA - comparisonsB;
        }
        return compareIds(a, b);
      })
      .slice(0, cohortSize);

    const rng = new Rng(deriveCallSeed(state));
    shuffle(cohort, rng);
    const sampled = cohort.slice(0, sampleSize);

    for (const id of sampled) {
      const location = indexInGroup.get(id);
      if (location === undefined) {
        continue;
      }
      const group = sortedGroups.get(location.key);
      if (group === undefined || group.length < 2) {
        continue;
      }
      const pick = rng.nextInt(group.length - 1);
      const partnerIndex = pick >= location.index ? pick + 1 : pick;
      const partner = group[partnerIndex];
      if (partner !== undefined) {
        addCandidate(id, partner);
      }
    }
  }

  return [...candidateMap.entries()]
    .sort(([keyA], [keyB]) => compareIds(keyA, keyB))
    .map(([, pair]) => pair);
}

/** Default active matchmaker: closeness + uncertainty + cooldown + exhaustion. */
export class ActiveMatchmaker implements Matchmaker {
  selectNextPair(state: EngineState): PairSelection | null {
    const excluded = new Set(state.excluded);
    const active = state.items.filter((id) => !excluded.has(id) && state.ratings[id] !== undefined);
    if (active.length < 2) {
      return null;
    }

    const config = state.config;
    const { matchmaking, bucketing } = config;
    const strict = bucketing.mode === "strict";

    const pairCounts = new Map<string, number>();
    const tiedPairs = new Set<string>();
    const skippedPairs = new Set<string>();
    for (const [first, second] of state.skippedPairs) {
      skippedPairs.add(pairKey(first, second));
    }
    for (const event of state.history) {
      const key = pairKey(event.a, event.b);
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      if (event.choice === "tie" || config.choices[event.choice]?.scoreA === 0.5) {
        tiedPairs.add(key);
      }
    }

    const recentItems = new Set<ItemId>();
    if (matchmaking.cooldownWindow > 0) {
      const start = Math.max(0, state.history.length - matchmaking.cooldownWindow);
      for (const event of state.history.slice(start)) {
        recentItems.add(event.a);
        recentItems.add(event.b);
      }
    }

    const focusSet = focusSetFor(state, active, state.ratings);
    const candidates = generateCandidates(state, active, state.ratings);
    const uncertaintyScale = 2 * config.rating.initialSigma;

    let best: PairSelection | null = null;
    let bestTotal = Number.NEGATIVE_INFINITY;

    for (const [a, b] of candidates) {
      if (strict && bucketOf(state, a) !== bucketOf(state, b)) {
        continue;
      }
      const ratingA = state.ratings[a];
      const ratingB = state.ratings[b];
      if (ratingA === undefined || ratingB === undefined) {
        continue;
      }

      const key = pairKey(a, b);
      const repeatCount = pairCounts.get(key) ?? 0;
      if (repeatCount >= matchmaking.maxPairRepeats) {
        continue;
      }
      if (skippedPairs.has(key) || tiedPairs.has(key)) {
        continue;
      }

      const probability = Math.min(
        1,
        Math.max(0, state.ratingModel.winProbability(ratingA, ratingB)),
      );
      const closeness = matchmaking.closenessWeight * (4 * probability * (1 - probability));
      const uncertainty =
        matchmaking.uncertaintyWeight * ((ratingA.sigma + ratingB.sigma) / uncertaintyScale);
      const unplayed =
        matchmaking.unplayedBonus *
        ((ratingA.comparisons === 0 ? 1 : 0) + (ratingB.comparisons === 0 ? 1 : 0));
      const focusMultiplier =
        focusSet !== null && (focusSet.has(a) || focusSet.has(b)) ? matchmaking.focusMultiplier : 1;
      const cooldownHits = (recentItems.has(a) ? 1 : 0) + (recentItems.has(b) ? 1 : 0);
      const cooldownPenalty = cooldownHits === 0 ? 0 : -matchmaking.cooldownPenalty * cooldownHits;
      const repeatPenalty = repeatCount === 0 ? 0 : -matchmaking.repeatPenalty * repeatCount;
      const total =
        (closeness + uncertainty + unplayed) * focusMultiplier + cooldownPenalty + repeatPenalty;

      if (total > bestTotal) {
        bestTotal = total;
        const reason: PairScoreBreakdown = {
          closeness,
          uncertainty,
          unplayed,
          focusMultiplier,
          cooldownPenalty,
          repeatPenalty,
          total,
        };
        best = { a, b, reason };
      }
    }

    return best;
  }
}

/** Convenience factory for the default active matchmaker. */
export function createActiveMatchmaker(): ActiveMatchmaker {
  return new ActiveMatchmaker();
}
