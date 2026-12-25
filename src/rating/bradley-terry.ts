import { resolveConfig } from "../config.js";
import { ValidationError } from "../errors.js";
import type { ItemId, Rating, RatingConfig } from "../types.js";
import type { RatingModel, RatingReplayContext } from "./types.js";

function logistic(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function assertOutcome(scoreA: number, weight: number): void {
  if (!Number.isFinite(scoreA) || scoreA < 0 || scoreA > 1) {
    throw new ValidationError("scoreA must be a finite number in [0, 1]");
  }
  if (!Number.isFinite(weight) || weight <= 0) {
    throw new ValidationError("weight must be a finite number greater than 0");
  }
}

/** Default graded Bayesian Bradley-Terry model (Weng-Lin style). */
export class BradleyTerryModel implements RatingModel {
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
    const varianceA = a.sigma * a.sigma;
    const varianceB = b.sigma * b.sigma;
    const c = Math.sqrt(varianceA + varianceB + 2 * this.config.beta * this.config.beta);
    return logistic((a.mu - b.mu) / c);
  }

  update(a: Rating, b: Rating, scoreA: number, weight: number): [Rating, Rating] {
    assertOutcome(scoreA, weight);
    const { beta, minSigma, sigmaDecay } = this.config;
    const varianceA = a.sigma * a.sigma;
    const varianceB = b.sigma * b.sigma;
    const cSquared = varianceA + varianceB + 2 * beta * beta;
    const c = Math.sqrt(cSquared);
    const p = logistic((a.mu - b.mu) / c);
    const surprise = scoreA - p;

    const muA = a.mu + (varianceA / c) * weight * surprise;
    const muB = b.mu - (varianceB / c) * weight * surprise;

    const information = p * (1 - p) * weight;
    const shrinkA = Math.max(0, 1 - (sigmaDecay * information * varianceA) / cSquared);
    const shrinkB = Math.max(0, 1 - (sigmaDecay * information * varianceB) / cSquared);
    const minVariance = minSigma * minSigma;
    const sigmaA = Math.sqrt(Math.max(minVariance, varianceA * shrinkA));
    const sigmaB = Math.sqrt(Math.max(minVariance, varianceB * shrinkB));

    const isTie = scoreA === 0.5;
    const aWon = scoreA > 0.5;
    return [
      {
        mu: muA,
        sigma: sigmaA,
        comparisons: a.comparisons + 1,
        wins: a.wins + (isTie ? 0 : aWon ? 1 : 0),
        losses: a.losses + (isTie ? 0 : aWon ? 0 : 1),
        ties: a.ties + (isTie ? 1 : 0),
      },
      {
        mu: muB,
        sigma: sigmaB,
        comparisons: b.comparisons + 1,
        wins: b.wins + (isTie ? 0 : aWon ? 0 : 1),
        losses: b.losses + (isTie ? 0 : aWon ? 1 : 0),
        ties: b.ties + (isTie ? 1 : 0),
      },
    ];
  }

  recomputeAll(
    ratings: Readonly<Record<ItemId, Rating>>,
    context: RatingReplayContext,
    iterations: number,
  ): Record<ItemId, Rating> {
    const passes = Math.max(1, Math.trunc(iterations));
    const damping = 1 / passes;
    const refined: Record<ItemId, Rating> = {};
    for (const [id, rating] of Object.entries(ratings)) {
      refined[id] = { ...rating };
    }

    for (let pass = 0; pass < passes; pass += 1) {
      for (const event of context.events) {
        const currentA = refined[event.a];
        const currentB = refined[event.b];
        const choice = context.choices[event.choice];
        if (currentA === undefined || currentB === undefined || choice === undefined) {
          continue;
        }
        const [nextA, nextB] = this.update(
          currentA,
          currentB,
          choice.scoreA,
          choice.weight * damping,
        );
        refined[event.a] = {
          ...nextA,
          comparisons: currentA.comparisons,
          wins: currentA.wins,
          losses: currentA.losses,
          ties: currentA.ties,
        };
        refined[event.b] = {
          ...nextB,
          comparisons: currentB.comparisons,
          wins: currentB.wins,
          losses: currentB.losses,
          ties: currentB.ties,
        };
      }
    }
    return refined;
  }
}

/** Convenience factory for the default rating model. */
export function createBradleyTerryModel(config: Partial<RatingConfig> = {}): BradleyTerryModel {
  return new BradleyTerryModel(config);
}
