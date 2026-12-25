import { ValidationError } from "../errors.js";
import type { ItemId, RankingConfig } from "../types.js";

/** Initial Gaussian belief seeded for one item from its bucket assignment. */
export interface BucketPrior {
  mu: number;
  sigma: number;
  bucket: string | null;
  bucketIndex: number | null;
}

/**
 * Compute the prior mu for a bucket. Buckets are centered on initialMu so the
 * middle bucket (or unassigned items) receive the neutral prior.
 */
export function bucketPriorMu(
  bucketIndex: number,
  bucketCount: number,
  config: Pick<RankingConfig, "rating" | "bucketing">,
): number {
  if (!Number.isInteger(bucketIndex) || bucketIndex < 0 || bucketIndex >= bucketCount) {
    throw new ValidationError("bucketIndex must be a valid index into bucketOrder");
  }
  const center = (bucketCount - 1) / 2;
  const offset =
    (center - bucketIndex) * config.bucketing.bucketSpacing * config.rating.initialSigma;
  return config.rating.initialMu + offset;
}

/**
 * Seed initial priors for items from their bucket assignments.
 * Unassigned (null) items receive (initialMu, initialSigma).
 */
export function seedBucketPriors(
  items: readonly ItemId[],
  buckets: Readonly<Record<ItemId, string | null>>,
  config: RankingConfig,
): Record<ItemId, BucketPrior> {
  const seen = new Set<ItemId>();
  for (const item of items) {
    if (seen.has(item)) {
      throw new ValidationError(`Duplicate item id "${item}"`);
    }
    seen.add(item);
  }

  const order = config.bucketing.bucketOrder;
  const indexByBucket = new Map<string, number>();
  for (const [index, bucket] of order.entries()) {
    indexByBucket.set(bucket, index);
  }

  const unassignedSigma = Math.max(config.rating.minSigma, config.rating.initialSigma);
  const bucketedSigma = Math.max(config.rating.minSigma, config.bucketing.bucketSigma);
  const priors: Record<ItemId, BucketPrior> = {};

  for (const item of items) {
    const bucket = buckets[item] ?? null;
    if (bucket === null) {
      priors[item] = {
        mu: config.rating.initialMu,
        sigma: unassignedSigma,
        bucket: null,
        bucketIndex: null,
      };
      continue;
    }
    const bucketIndex = indexByBucket.get(bucket);
    if (bucketIndex === undefined) {
      throw new ValidationError(`Unknown bucket "${bucket}" for item "${item}"`);
    }
    priors[item] = {
      mu: bucketPriorMu(bucketIndex, order.length, config),
      sigma: bucketedSigma,
      bucket,
      bucketIndex,
    };
  }

  return priors;
}
