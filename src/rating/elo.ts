import { resolveConfig } from "../config.js";
import { ValidationError } from "../errors.js";
import type { Rating, RatingConfig } from "../types.js";
import type { RatingModel } from "./types.js";

function logistic(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

/** Simple graded Elo alternative with a decaying uncertainty proxy. */
export class EloModel implements RatingModel {
  readonly config: RatingConfig;

  constructor(config: Partial<RatingConfig> = {}) {
    this.config = resolveConfig({ rating: config }).rating;
  }

  initialRating(mu = this.config.initialMu, sigma = this.config.initialSigma): Rating {
    if (!Number.isFinite(mu) || !Number.isFinite(sigma) || sigma <= 0) {
      throw new ValidationError("Initial rating requires a finite mu and positive sigma");
    }
    return {
      mu,
      sigma: Math.max(this.config.minSigma, sigma),
      comparisons: 0,
      wins: 0,
      losses: 0,
      ties: 0,
    };
  }

  winProbability(a: Rating, b: Rating): number {
    return logistic((a.mu - b.mu) / this.config.eloScale);
  }

  update(a: Rating, b: Rating, scoreA: number, weight: number): [Rating, Rating] {
    if (!Number.isFinite(scoreA) || scoreA < 0 || scoreA > 1) {
      throw new ValidationError("scoreA must be a finite number in [0, 1]");
    }
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new ValidationError("weight must be a finite number greater than 0");
    }

    const expectedA = this.winProbability(a, b);
    const delta = this.config.kFactor * weight * (scoreA - expectedA);
    const comparisonsA = a.comparisons + 1;
    const comparisonsB = b.comparisons + 1;
    const sigmaA = Math.max(
      this.config.minSigma,
      this.config.initialSigma / Math.sqrt(1 + comparisonsA),
    );
    const sigmaB = Math.max(
      this.config.minSigma,
      this.config.initialSigma / Math.sqrt(1 + comparisonsB),
    );

    const isTie = scoreA === 0.5;
    const aWon = scoreA > 0.5;
    return [
      {
        mu: a.mu + delta,
        sigma: sigmaA,
        comparisons: comparisonsA,
        wins: a.wins + (isTie ? 0 : aWon ? 1 : 0),
        losses: a.losses + (isTie ? 0 : aWon ? 0 : 1),
        ties: a.ties + (isTie ? 1 : 0),
      },
      {
        mu: b.mu - delta,
        sigma: sigmaB,
        comparisons: comparisonsB,
        wins: b.wins + (isTie ? 0 : aWon ? 0 : 1),
        losses: b.losses + (isTie ? 0 : aWon ? 1 : 0),
        ties: b.ties + (isTie ? 1 : 0),
      },
    ];
  }
}

/** Convenience factory for the graded Elo model. */
export function createEloModel(config: Partial<RatingConfig> = {}): EloModel {
  return new EloModel(config);
}
