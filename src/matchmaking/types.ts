import type { RatingModel } from "../rating/types.js";
import type { ComparisonEvent, ItemId, RankingConfig, Rating } from "../types.js";

/** Runtime state supplied to a matchmaker (derived; never serialized). */
export interface EngineState {
  seed: number;
  config: RankingConfig;
  items: readonly ItemId[];
  buckets: Readonly<Record<ItemId, string | null>>;
  excluded: readonly ItemId[];
  ratings: Readonly<Record<ItemId, Rating>>;
  history: readonly ComparisonEvent[];
  skippedPairs: readonly (readonly [ItemId, ItemId])[];
  /** Optional item priority order used to schedule early comparisons. */
  initialOrder?: readonly ItemId[];
  ratingModel: RatingModel;
}

/**
 * Full scoring trace for a selected pair. All cost fields except the focus
 * multiplier are already weighted contributions to total; penalty fields are
 * negative.
 */
export interface PairScoreBreakdown {
  closeness: number;
  uncertainty: number;
  unplayed: number;
  focusMultiplier: number;
  cooldownPenalty: number;
  repeatPenalty: number;
  total: number;
}

export interface PairSelection {
  a: ItemId;
  b: ItemId;
  reason?: PairScoreBreakdown;
}

/** Pluggable next-pair selection strategy. */
export interface Matchmaker {
  selectNextPair(state: EngineState): PairSelection | null;
}
