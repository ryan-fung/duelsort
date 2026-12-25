import { ValidationError } from "../errors.js";
import type { RankedItem, TierGroup, TieringOptions, TieringStrategy } from "../types.js";

const VALID_STRATEGIES: readonly TieringStrategy[] = [
  "natural-breaks",
  "quantile",
  "z-score",
  "bucket",
];

function validateLabels(tierLabels: readonly string[]): void {
  if (tierLabels.length === 0) {
    throw new ValidationError("tierLabels must contain at least one label");
  }
  const seen = new Set<string>();
  for (const [index, label] of tierLabels.entries()) {
    if (typeof label !== "string" || label.length === 0) {
      throw new ValidationError(`tierLabels[${index}] must be a non-empty string`);
    }
    if (seen.has(label)) {
      throw new ValidationError(`tierLabels[${index}] duplicates label "${label}"`);
    }
    seen.add(label);
  }
}

function buildGroup(label: string, items: RankedItem[]): TierGroup {
  if (items.length === 0) {
    return { label, items: [], minMu: null, maxMu: null };
  }
  let minMu = Number.POSITIVE_INFINITY;
  let maxMu = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    if (item.mu < minMu) {
      minMu = item.mu;
    }
    if (item.mu > maxMu) {
      maxMu = item.mu;
    }
  }
  return { label, items, minMu, maxMu };
}

function emptyGroups(tierLabels: readonly string[]): TierGroup[] {
  return tierLabels.map((label) => buildGroup(label, []));
}

/** Acklam's inverse normal CDF approximation. */
function normalQuantile(probability: number): number {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, probability));
  const a = [
    -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716,
    2.506628277459239,
  ];
  const b = [
    -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972,
    -13.28068155288572,
  ];
  const c = [
    -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;
  const high = 1 - low;
  const a0 = a[0] ?? 0;
  const a1 = a[1] ?? 0;
  const a2 = a[2] ?? 0;
  const a3 = a[3] ?? 0;
  const a4 = a[4] ?? 0;
  const a5 = a[5] ?? 0;
  const b0 = b[0] ?? 0;
  const b1 = b[1] ?? 0;
  const b2 = b[2] ?? 0;
  const b3 = b[3] ?? 0;
  const b4 = b[4] ?? 0;
  const c0 = c[0] ?? 0;
  const c1 = c[1] ?? 0;
  const c2 = c[2] ?? 0;
  const c3 = c[3] ?? 0;
  const c4 = c[4] ?? 0;
  const c5 = c[5] ?? 0;
  const d0 = d[0] ?? 0;
  const d1 = d[1] ?? 0;
  const d2 = d[2] ?? 0;
  const d3 = d[3] ?? 0;

  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) /
      ((((d0 * q + d1) * q + d2) * q + d3) * q + 1)
    );
  }
  if (p <= high) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a0 * r + a1) * r + a2) * r + a3) * r + a4) * r + a5) * q) /
      (((((b0 * r + b1) * r + b2) * r + b3) * r + b4) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return (
    -(((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) /
    ((((d0 * q + d1) * q + d2) * q + d3) * q + 1)
  );
}

function naturalBreaksGroups(
  rankedItems: readonly RankedItem[],
  tierLabels: readonly string[],
  minTierSize: number,
): TierGroup[] {
  const count = rankedItems.length;
  if (count === 0) {
    return emptyGroups(tierLabels);
  }
  if (minTierSize > count) {
    throw new ValidationError("options.minTierSize cannot exceed the number of ranked items");
  }
  const clusterCount = Math.min(tierLabels.length, Math.floor(count / minTierSize));
  const sorted = [...rankedItems].sort((a, b) => {
    if (a.mu !== b.mu) {
      return b.mu - a.mu;
    }
    return a.rank - b.rank;
  });

  const prefix = new Array<number>(count + 1).fill(0);
  const prefixSquared = new Array<number>(count + 1).fill(0);
  for (let i = 0; i < count; i += 1) {
    const entry = sorted[i];
    const value = entry?.mu ?? 0;
    prefix[i + 1] = (prefix[i] ?? 0) + value;
    prefixSquared[i + 1] = (prefixSquared[i] ?? 0) + value * value;
  }

  const segmentCost = (start: number, end: number): number => {
    const size = end - start;
    const sum = (prefix[end] ?? 0) - (prefix[start] ?? 0);
    const sumSquared = (prefixSquared[end] ?? 0) - (prefixSquared[start] ?? 0);
    return Math.max(0, sumSquared - (sum * sum) / size);
  };

  const dp: number[][] = Array.from({ length: clusterCount + 1 }, () =>
    new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY),
  );
  const previous: number[][] = Array.from({ length: clusterCount + 1 }, () =>
    new Array<number>(count + 1).fill(-1),
  );
  const firstRow = dp[0];
  if (firstRow !== undefined) {
    firstRow[0] = 0;
  }

  for (let clusters = 1; clusters <= clusterCount; clusters += 1) {
    const row = dp[clusters];
    const priorRow = dp[clusters - 1];
    const backRow = previous[clusters];
    if (row === undefined || priorRow === undefined || backRow === undefined) {
      continue;
    }
    for (let end = clusters * minTierSize; end <= count; end += 1) {
      let bestCost = Number.POSITIVE_INFINITY;
      let bestStart = -1;
      const minStart = (clusters - 1) * minTierSize;
      for (let start = minStart; start <= end - minTierSize; start += 1) {
        const priorCost = priorRow[start] ?? Number.POSITIVE_INFINITY;
        if (!Number.isFinite(priorCost)) {
          continue;
        }
        const candidate = priorCost + segmentCost(start, end);
        if (candidate < bestCost) {
          bestCost = candidate;
          bestStart = start;
        }
      }
      row[end] = bestCost;
      backRow[end] = bestStart;
    }
  }

  const boundaries: number[] = [count];
  let cursor = count;
  for (let clusters = clusterCount; clusters >= 1; clusters -= 1) {
    const start = previous[clusters]?.[cursor] ?? -1;
    if (start < 0) {
      throw new ValidationError(
        "Unable to partition items into tiers with the requested constraints",
      );
    }
    boundaries.push(start);
    cursor = start;
  }
  boundaries.reverse();

  const groups: TierGroup[] = [];
  for (let cluster = 0; cluster < clusterCount; cluster += 1) {
    const start = boundaries[cluster] ?? 0;
    const end = boundaries[cluster + 1] ?? count;
    const items = sorted.slice(start, end).sort((a, b) => a.rank - b.rank);
    groups.push(buildGroup(tierLabels[cluster] ?? `Tier ${cluster + 1}`, items));
  }
  for (let index = clusterCount; index < tierLabels.length; index += 1) {
    groups.push(buildGroup(tierLabels[index] ?? `Tier ${index + 1}`, []));
  }
  return groups;
}

function quantileGroups(
  rankedItems: readonly RankedItem[],
  tierLabels: readonly string[],
): TierGroup[] {
  const count = rankedItems.length;
  const tierCount = tierLabels.length;
  if (count === 0) {
    return emptyGroups(tierLabels);
  }
  const baseSize = Math.floor(count / tierCount);
  const remainder = count % tierCount;
  const groups: TierGroup[] = [];
  let offset = 0;
  for (let tier = 0; tier < tierCount; tier += 1) {
    const size = baseSize + (tier < remainder ? 1 : 0);
    const items = rankedItems.slice(offset, offset + size);
    groups.push(buildGroup(tierLabels[tier] ?? `Tier ${tier + 1}`, items));
    offset += size;
  }
  return groups;
}

function zScoreGroups(
  rankedItems: readonly RankedItem[],
  tierLabels: readonly string[],
): TierGroup[] {
  const count = rankedItems.length;
  const tierCount = tierLabels.length;
  if (count === 0) {
    return emptyGroups(tierLabels);
  }
  let sum = 0;
  for (const item of rankedItems) {
    sum += item.mu;
  }
  const mean = sum / count;
  let squaredDeviations = 0;
  for (const item of rankedItems) {
    const deviation = item.mu - mean;
    squaredDeviations += deviation * deviation;
  }
  const standardDeviation = Math.sqrt(squaredDeviations / count);

  const thresholds: number[] = [];
  for (let tier = 1; tier < tierCount; tier += 1) {
    thresholds.push(normalQuantile(1 - tier / tierCount));
  }

  const buckets: RankedItem[][] = Array.from({ length: tierCount }, () => []);
  for (const item of rankedItems) {
    const z = standardDeviation === 0 ? 0 : (item.mu - mean) / standardDeviation;
    let tier = 0;
    while (tier < thresholds.length) {
      const bound = thresholds[tier];
      if (bound === undefined || z >= bound) {
        break;
      }
      tier += 1;
    }
    buckets[tier]?.push(item);
  }

  return tierLabels.map((label, tier) => buildGroup(label, buckets[tier] ?? []));
}

function bucketGroups(rankedItems: readonly RankedItem[]): TierGroup[] {
  const grouped = new Map<string | null, RankedItem[]>();
  for (const item of rankedItems) {
    const key = item.bucket;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, [item]);
    } else {
      existing.push(item);
    }
  }
  const groups: TierGroup[] = [];
  for (const [bucket, items] of grouped) {
    groups.push(buildGroup(bucket ?? "Unassigned", items));
  }
  return groups;
}

/**
 * Assign ranked items to ordered tiers (highest first).
 *
 * - natural-breaks: optimal 1D k-means / Jenks partition of mu into K clusters.
 * - quantile: contiguous slices of the ranked list with top tiers taking extras.
 * - z-score: normal-quantile standard-deviation bands around mean mu.
 * - bucket: groups by the items' existing bucket values (labels are bucket names).
 */
export function assignTiers(
  rankedItems: readonly RankedItem[],
  tierLabels: readonly string[],
  options?: TieringOptions,
): TierGroup[] {
  validateLabels(tierLabels);
  const strategy = options?.strategy ?? "natural-breaks";
  if (!VALID_STRATEGIES.includes(strategy)) {
    throw new ValidationError(`Unknown tiering strategy "${String(strategy)}"`);
  }
  const minTierSize = options?.minTierSize ?? 1;
  if (!Number.isInteger(minTierSize) || minTierSize < 1) {
    throw new ValidationError("options.minTierSize must be an integer >= 1");
  }

  switch (strategy) {
    case "natural-breaks":
      return naturalBreaksGroups(rankedItems, tierLabels, minTierSize);
    case "quantile":
      return quantileGroups(rankedItems, tierLabels);
    case "z-score":
      return zScoreGroups(rankedItems, tierLabels);
    case "bucket":
      return bucketGroups(rankedItems);
  }
}
