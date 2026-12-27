import type {
  ComparisonEvent,
  DeepPartial,
  EngineState,
  ItemId,
  RankingConfig,
  Rating,
} from "../src/index.js";
import { createRatingModel, resolveConfig, seedBucketPriors } from "../src/index.js";

export interface StateOptions {
  seed?: number;
  config?: DeepPartial<RankingConfig>;
  items: ItemId[];
  buckets?: Record<ItemId, string | null>;
  excluded?: ItemId[];
  history?: ComparisonEvent[];
  skippedPairs?: [ItemId, ItemId][];
  initialOrder?: ItemId[];
  ratingOverrides?: Record<ItemId, Partial<Rating>>;
}

export function neutralRating(mu = 25, sigma = 25 / 3, comparisons = 0): Rating {
  return { mu, sigma, comparisons, wins: 0, losses: 0, ties: 0 };
}

export function makeState(options: StateOptions): EngineState {
  const config = resolveConfig(options.config);
  const model = createRatingModel(config.rating);
  const buckets: Record<ItemId, string | null> = {};
  for (const item of options.items) {
    buckets[item] = options.buckets?.[item] ?? null;
  }
  const priors = seedBucketPriors(options.items, buckets, config);
  const ratings: Record<ItemId, Rating> = {};
  for (const item of options.items) {
    const prior = priors[item];
    if (prior === undefined) {
      throw new Error(`Missing prior for ${item}`);
    }
    ratings[item] = model.initialRating(prior.mu, prior.sigma);
  }
  for (const event of options.history ?? []) {
    const ratingA = ratings[event.a];
    const ratingB = ratings[event.b];
    const choice = config.choices[event.choice];
    if (ratingA === undefined || ratingB === undefined || choice === undefined) {
      throw new Error("Invalid test history");
    }
    const [nextA, nextB] = model.update(ratingA, ratingB, choice.scoreA, choice.weight);
    ratings[event.a] = nextA;
    ratings[event.b] = nextB;
  }
  for (const [item, override] of Object.entries(options.ratingOverrides ?? {})) {
    const existing = ratings[item];
    if (existing !== undefined) {
      ratings[item] = { ...existing, ...override };
    }
  }
  const state: EngineState = {
    seed: options.seed ?? 1,
    config,
    items: options.items,
    buckets,
    excluded: options.excluded ?? [],
    ratings,
    history: options.history ?? [],
    skippedPairs: options.skippedPairs ?? [],
    ratingModel: model,
  };
  if (options.initialOrder !== undefined) {
    state.initialOrder = options.initialOrder;
  }
  return state;
}

export function event(id: string, a: ItemId, b: ItemId, choice = "a_lot"): ComparisonEvent {
  return { id, a, b, choice };
}
