import { describe, expect, it } from "vitest";
import type { ItemId, Rating } from "../src/index.js";
import {
  BradleyTerryModel,
  createRatingModel,
  EloModel,
  resolveConfig,
  ValidationError,
} from "../src/index.js";

const equalRating = (model: BradleyTerryModel | EloModel): Rating => model.initialRating();

describe("BradleyTerryModel", () => {
  it("starts with the documented neutral rating", () => {
    const model = new BradleyTerryModel();
    const rating = model.initialRating();
    expect(rating.mu).toBe(25);
    expect(rating.sigma).toBeCloseTo(25 / 3, 12);
    expect(rating).toMatchObject({ comparisons: 0, wins: 0, losses: 0, ties: 0 });
    expect(model.initialRating(10, 2)).toMatchObject({ mu: 10, sigma: 2 });
    expect(model.initialRating(10, 0.01).sigma).toBe(0.5);
  });

  it("computes calibrated win probabilities", () => {
    const model = new BradleyTerryModel();
    const a = model.initialRating(25, 5);
    const b = model.initialRating(25, 5);
    const c = model.initialRating(35, 5);
    expect(model.winProbability(a, b)).toBeCloseTo(0.5, 12);
    expect(model.winProbability(a, c)).toBeLessThan(0.5);
    expect(model.winProbability(c, a)).toBeGreaterThan(0.5);
    expect(model.winProbability(a, c) + model.winProbability(c, a)).toBeCloseTo(1, 12);
  });

  it("updates mu, sigma, and counters in the right direction", () => {
    const model = new BradleyTerryModel();
    const a = equalRating(model);
    const b = equalRating(model);
    const [winner, loser] = model.update(a, b, 1, 1.8);

    expect(winner.mu).toBeGreaterThan(a.mu);
    expect(loser.mu).toBeLessThan(b.mu);
    expect(winner.mu - a.mu).toBeCloseTo(b.mu - loser.mu, 12);
    expect(winner.sigma).toBeLessThan(a.sigma);
    expect(loser.sigma).toBeLessThan(b.sigma);
    expect(winner.comparisons).toBe(1);
    expect(winner.wins).toBe(1);
    expect(winner.losses).toBe(0);
    expect(loser.losses).toBe(1);
    expect(loser.wins).toBe(0);
  });

  it("makes a_lot move more than a_slight", () => {
    const model = new BradleyTerryModel();
    const a = equalRating(model);
    const b = equalRating(model);
    const [lotWinner] = model.update(a, b, 1, 1.8);
    const [slightWinner] = model.update(a, b, 1, 0.7);
    expect(lotWinner.mu).toBeGreaterThan(slightWinner.mu);
    expect(lotWinner.sigma).toBeLessThan(slightWinner.sigma);
  });

  it("treats tie outcomes symmetrically and records ties", () => {
    const model = new BradleyTerryModel();
    const a = equalRating(model);
    const b = equalRating(model);
    const [nextA, nextB] = model.update(a, b, 0.5, 0.8);
    expect(nextA.mu).toBeCloseTo(nextB.mu, 12);
    expect(nextA.mu).toBeCloseTo(a.mu, 12);
    expect(nextA.sigma).toBeLessThan(a.sigma);
    expect(nextA.ties).toBe(1);
    expect(nextB.ties).toBe(1);
    expect(nextA.wins + nextA.losses).toBe(0);
  });

  it("never drops sigma below minSigma even after many updates", () => {
    const model = new BradleyTerryModel({ minSigma: 0.5 });
    let a = model.initialRating();
    let b = model.initialRating();
    for (let i = 0; i < 200; i += 1) {
      [a, b] = model.update(a, b, 1, 1.8);
    }
    expect(a.sigma).toBeGreaterThanOrEqual(0.5);
    expect(b.sigma).toBeGreaterThanOrEqual(0.5);
    expect(a.sigma).toBeGreaterThan(0.5);
    expect(Number.isFinite(a.mu)).toBe(true);
    expect(Number.isFinite(b.mu)).toBe(true);

    // Repeated ties keep p at 0.5, exercising the hard minSigma clamp.
    const clampedModel = new BradleyTerryModel({ minSigma: 5 });
    let tiedA = clampedModel.initialRating();
    let tiedB = clampedModel.initialRating();
    for (let i = 0; i < 200; i += 1) {
      [tiedA, tiedB] = clampedModel.update(tiedA, tiedB, 0.5, 0.8);
    }
    expect(tiedA.sigma).toBe(5);
    expect(tiedB.sigma).toBe(5);
  });

  it("respects sigmaDecay", () => {
    const a = new BradleyTerryModel({ sigmaDecay: 1 }).initialRating();
    const fast = new BradleyTerryModel({ sigmaDecay: 1.5 });
    const slow = new BradleyTerryModel({ sigmaDecay: 0.5 });
    const [, fastB] = fast.update(a, a, 1, 1.8);
    const [, slowB] = slow.update(a, a, 1, 1.8);
    expect(fastB.sigma).toBeLessThan(slowB.sigma);
  });

  it("keeps ratings finite through contradictory cycles", () => {
    const model = new BradleyTerryModel();
    let ratings: Record<ItemId, Rating> = {
      A: model.initialRating(),
      B: model.initialRating(),
      C: model.initialRating(),
    };
    const cycle: [ItemId, ItemId][] = [
      ["A", "B"],
      ["B", "C"],
      ["C", "A"],
    ];
    for (let round = 0; round < 40; round += 1) {
      for (const [a, b] of cycle) {
        const currentA = ratings[a];
        const currentB = ratings[b];
        if (currentA === undefined || currentB === undefined) {
          throw new Error("missing rating");
        }
        const [nextA, nextB] = model.update(currentA, currentB, 1, 1.8);
        ratings = { ...ratings, [a]: nextA, [b]: nextB };
      }
    }
    for (const rating of Object.values(ratings)) {
      expect(Number.isFinite(rating.mu)).toBe(true);
      expect(Number.isFinite(rating.sigma)).toBe(true);
      expect(rating.sigma).toBeGreaterThanOrEqual(model.config.minSigma);
    }
  });

  it("batch-refines deterministically while preserving counters", () => {
    const model = new BradleyTerryModel({ mode: "batch-refined" });
    const a = model.initialRating();
    const b = model.initialRating();
    const [onlineA, onlineB] = model.update(a, b, 1, 1.8);
    const ratings = { a: onlineA, b: onlineB };
    const context = {
      initialRatings: { a, b },
      events: [{ id: "e1", a: "a", b: "b", choice: "a_lot" }],
      choices: resolveConfig().choices,
    };

    const first = model.recomputeAll(ratings, context, 8);
    const second = model.recomputeAll(ratings, context, 8);
    expect(first).toEqual(second);
    expect(first.a?.comparisons).toBe(1);
    expect(first.b?.comparisons).toBe(1);
    expect(first.a?.mu).toBeGreaterThan(onlineA.mu);
    expect(first.a?.sigma).toBeLessThan(onlineA.sigma);
    expect(first.a?.sigma).toBeGreaterThanOrEqual(model.config.minSigma);
    expect(ratings).toEqual({ a: onlineA, b: onlineB });
  });

  it("rejects invalid outcomes and inputs", () => {
    const model = new BradleyTerryModel();
    const a = model.initialRating();
    expect(() => model.update(a, a, Number.NaN, 1)).toThrow(ValidationError);
    expect(() => model.update(a, a, 1.2, 1)).toThrow(ValidationError);
    expect(() => model.update(a, a, 1, 0)).toThrow(ValidationError);
    expect(() => model.initialRating(Number.NaN, 1)).toThrow(ValidationError);
    expect(() => model.initialRating(1, 0)).toThrow(ValidationError);
  });
});

describe("EloModel", () => {
  it("implements graded Elo updates with a decaying sigma proxy", () => {
    const model = new EloModel();
    const a = equalRating(model);
    const b = equalRating(model);
    expect(model.winProbability(a, b)).toBeCloseTo(0.5, 12);
    const [winner, loser] = model.update(a, b, 1, 1.8);
    expect(winner.mu).toBeGreaterThan(a.mu);
    expect(loser.mu).toBeLessThan(b.mu);
    expect(winner.mu - a.mu).toBeCloseTo(b.mu - loser.mu, 12);
    expect(winner.sigma).toBeCloseTo(model.config.initialSigma / Math.sqrt(2), 12);
    expect(loser.sigma).toBeCloseTo(model.config.initialSigma / Math.sqrt(2), 12);
    expect(winner.wins).toBe(1);
    expect(loser.losses).toBe(1);

    let currentA: Rating = winner;
    let currentB: Rating = loser;
    for (let i = 0; i < 50; i += 1) {
      [currentA, currentB] = model.update(currentA, currentB, 0.5, 0.8);
    }
    expect(currentA.sigma).toBeGreaterThanOrEqual(model.config.minSigma);
    expect(currentB.sigma).toBeGreaterThanOrEqual(model.config.minSigma);
    expect(Number.isFinite(currentA.mu)).toBe(true);
    expect(currentB.mu).toBeGreaterThanOrEqual(loser.mu - 1e-9);
  });

  it("rejects invalid outcomes", () => {
    const model = new EloModel();
    const a = model.initialRating();
    expect(() => model.update(a, a, -0.1, 1)).toThrow(ValidationError);
    expect(() => model.update(a, a, 1, Number.POSITIVE_INFINITY)).toThrow(ValidationError);
  });
});

describe("createRatingModel", () => {
  it("selects a model from configuration", () => {
    expect(createRatingModel(resolveConfig().rating)).toBeInstanceOf(BradleyTerryModel);
    expect(createRatingModel(resolveConfig({ rating: { model: "elo" } }).rating)).toBeInstanceOf(
      EloModel,
    );
  });
});
