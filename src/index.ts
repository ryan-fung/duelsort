export type { BucketPrior } from "./bucketing/seeder.js";
export { bucketPriorMu, seedBucketPriors } from "./bucketing/seeder.js";
export {
  BUILT_IN_CHOICES,
  cloneConfig,
  defaultConfig,
  presets,
  resolveConfig,
  validateConfig,
} from "./config.js";
export {
  createSeparationConvergenceEstimator,
  estimateConvergence,
  SeparationConvergenceEstimator,
} from "./convergence/separation.js";
export type { ConvergenceEstimator } from "./convergence/types.js";
export { ValidationError } from "./errors.js";
export { ActiveMatchmaker, createActiveMatchmaker } from "./matchmaking/active.js";
export type {
  EngineState,
  Matchmaker,
  PairScoreBreakdown,
  PairSelection,
} from "./matchmaking/types.js";
export type { RatingModel, RatingReplayContext } from "./rating/index.js";
export {
  BradleyTerryModel,
  createBradleyTerryModel,
  createEloModel,
  createRatingModel,
  EloModel,
} from "./rating/index.js";
export { mulberry32, Rng } from "./rng.js";
export * from "./types.js";

export const VERSION = "0.1.0";
