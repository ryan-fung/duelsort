import type { EngineState } from "../matchmaking/types.js";
import type { ConvergenceStatus } from "../types.js";

/** Pluggable convergence / progress estimation strategy. */
export interface ConvergenceEstimator {
  estimate(state: EngineState): ConvergenceStatus;
}
