import { describe, expect, it } from "vitest";
import {
  bucketPriorMu,
  defaultConfig,
  resolveConfig,
  seedBucketPriors,
  ValidationError,
} from "../src/index.js";

describe("bucket prior seeding", () => {
  it("centers bucket priors around initialMu with linear spacing", () => {
    const config = resolveConfig({
      bucketing: { bucketOrder: ["Love", "Like", "Meh"], bucketSpacing: 1.5 },
    });
    const spacing = 1.5 * config.rating.initialSigma;
    const priors = seedBucketPriors(
      ["loveItem", "likeItem", "mehItem", "unassigned"],
      {
        loveItem: "Love",
        likeItem: "Like",
        mehItem: "Meh",
        unassigned: null,
      },
      config,
    );

    expect(priors.loveItem?.mu).toBeCloseTo(config.rating.initialMu + spacing, 12);
    expect(priors.likeItem?.mu).toBeCloseTo(config.rating.initialMu, 12);
    expect(priors.mehItem?.mu).toBeCloseTo(config.rating.initialMu - spacing, 12);
    expect(priors.unassigned?.mu).toBe(config.rating.initialMu);
    expect(priors.unassigned?.bucket).toBeNull();
    expect(priors.unassigned?.bucketIndex).toBeNull();

    expect(priors.loveItem?.sigma).toBe(config.bucketing.bucketSigma);
    expect(priors.loveItem?.sigma).toBeLessThan(priors.unassigned?.sigma ?? 0);
    expect(priors.unassigned?.sigma).toBe(config.rating.initialSigma);
    expect(priors.loveItem?.bucketIndex).toBe(0);
    expect(priors.mehItem?.bucketIndex).toBe(2);
  });

  it("works with the default five-bucket order", () => {
    const priors = seedBucketPriors(
      ["s", "a", "b", "c", "d"],
      { s: "S", a: "A", b: "B", c: "C", d: "D" },
      defaultConfig,
    );
    const step = defaultConfig.bucketing.bucketSpacing * defaultConfig.rating.initialSigma;
    expect(priors.s?.mu).toBeCloseTo(25 + 2 * step, 12);
    expect(priors.a?.mu).toBeCloseTo(25 + step, 12);
    expect(priors.b?.mu).toBeCloseTo(25, 12);
    expect(priors.c?.mu).toBeCloseTo(25 - step, 12);
    expect(priors.d?.mu).toBeCloseTo(25 - 2 * step, 12);
  });

  it("supports a single bucket and empty item lists", () => {
    const config = resolveConfig({ bucketing: { bucketOrder: ["Only"] } });
    const priors = seedBucketPriors(["x"], { x: "Only" }, config);
    expect(priors.x?.mu).toBe(25);
    expect(priors.x?.bucketIndex).toBe(0);
    expect(seedBucketPriors([], {}, config)).toEqual({});
  });

  it("treats missing assignments as unassigned", () => {
    const priors = seedBucketPriors(["x", "y"], { x: "A" }, defaultConfig);
    expect(priors.y).toMatchObject({ bucket: null, bucketIndex: null, mu: 25 });
  });

  it("clamps sigma to minSigma defensively", () => {
    const config = resolveConfig({ bucketing: { bucketSigma: 0.5 } });
    const priors = seedBucketPriors(["x"], { x: "A" }, config);
    expect(priors.x?.sigma).toBe(0.5);
  });

  it("calculates a prior mu directly and validates the index", () => {
    expect(bucketPriorMu(1, 3, defaultConfig)).toBe(25);
    expect(() => bucketPriorMu(-1, 3, defaultConfig)).toThrow(ValidationError);
    expect(() => bucketPriorMu(3, 3, defaultConfig)).toThrow(ValidationError);
    expect(() => bucketPriorMu(0.5, 3, defaultConfig)).toThrow(ValidationError);
  });

  it("throws ValidationError for unknown buckets and duplicate items", () => {
    expect(() => seedBucketPriors(["x"], { x: "Nope" }, defaultConfig)).toThrow(ValidationError);
    expect(() => seedBucketPriors(["x", "x"], { x: "A" }, defaultConfig)).toThrow(ValidationError);
  });
});
