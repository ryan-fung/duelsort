import type { ChoiceWeights, ComparisonEvent, ItemId, Rating } from "../types.js";

/** Context supplied to optional batch refinement passes. */
export interface RatingReplayContext {
  initialRatings: Readonly<Record<ItemId, Rating>>;
  events: readonly ComparisonEvent[];
  choices: Readonly<ChoiceWeights>;
}

/** Pluggable rating model contract. */
export interface RatingModel {
  initialRating(mu?: number, sigma?: number): Rating;
  update(a: Rating, b: Rating, scoreA: number, weight: number): [Rating, Rating];
  winProbability(a: Rating, b: Rating): number;
  /**
   * Optional iterative batch refinement. When absent, sessions stay online.
   * Implementations must return a fresh record and preserve outcome counters.
   */
  recomputeAll?(
    ratings: Readonly<Record<ItemId, Rating>>,
    context: RatingReplayContext,
    iterations: number,
  ): Record<ItemId, Rating>;
}
