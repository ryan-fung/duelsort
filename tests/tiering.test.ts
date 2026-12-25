import { describe, expect, it } from "vitest";
import type { RankedItem } from "../src/index.js";
import { assignTiers, ValidationError } from "../src/index.js";

function ranked(id: string, rank: number, mu: number, bucket: string | null = null): RankedItem {
  return {
    id,
    rank,
    mu,
    sigma: 1,
    ciLow: mu - 1.96,
    ciHigh: mu + 1.96,
    comparisons: 2,
    bucket,
  };
}

function ids(group: { items: RankedItem[] }): string[] {
  return group.items.map((item) => item.id);
}

describe("assignTiers", () => {
  it("finds natural breaks in mu with the default Jenks clustering", () => {
    const items = [
      ranked("high1", 1, 100),
      ranked("high2", 2, 99),
      ranked("high3", 3, 98),
      ranked("mid1", 4, 50),
      ranked("mid2", 5, 49),
      ranked("mid3", 6, 48),
      ranked("low1", 7, 10),
      ranked("low2", 8, 9),
    ];
    const groups = assignTiers(items, ["S", "A", "B"]);
    expect(groups.map((group) => group.label)).toEqual(["S", "A", "B"]);
    expect(groups.map(ids)).toEqual([
      ["high1", "high2", "high3"],
      ["mid1", "mid2", "mid3"],
      ["low1", "low2"],
    ]);
    expect(groups[0]?.minMu).toBe(98);
    expect(groups[0]?.maxMu).toBe(100);
    expect(groups[2]?.minMu).toBe(9);
    expect(groups[2]?.maxMu).toBe(10);
    expect(assignTiers(items, ["S", "A", "B"], { strategy: "natural-breaks" })).toEqual(groups);
  });

  it("returns empty trailing tiers when there are fewer items than labels", () => {
    const items = [ranked("a", 1, 20), ranked("b", 2, 10)];
    const groups = assignTiers(items, ["S", "A", "B", "C"]);
    expect(groups.map(ids)).toEqual([["a"], ["b"], [], []]);
    expect(groups[2]).toEqual({ label: "B", items: [], minMu: null, maxMu: null });
  });

  it("respects minTierSize for natural breaks", () => {
    const items = [
      ranked("a", 1, 100),
      ranked("b", 2, 99),
      ranked("c", 3, 98),
      ranked("d", 4, 80),
      ranked("e", 5, 50),
      ranked("f", 6, 49),
      ranked("g", 7, 20),
      ranked("h", 8, 10),
    ];
    const groups = assignTiers(items, ["S", "A", "B"], {
      strategy: "natural-breaks",
      minTierSize: 3,
    });
    expect(groups).toHaveLength(3);
    expect(groups[2]?.items).toEqual([]);
    expect(groups[0]?.items.length).toBeGreaterThanOrEqual(3);
    expect(groups[1]?.items.length).toBeGreaterThanOrEqual(3);
    expect(groups[0]?.items.length ?? 0).toBeGreaterThanOrEqual(3);
    expect((groups[0]?.items.length ?? 0) + (groups[1]?.items.length ?? 0)).toBe(items.length);
  });

  it("creates evenly sized quantile tiers with extras at the top", () => {
    const items = Array.from({ length: 10 }, (_, index) =>
      ranked(`item${index}`, index + 1, 100 - index * 8),
    );
    const groups = assignTiers(items, ["S", "A", "B"], { strategy: "quantile" });
    expect(groups.map((group) => group.items.length)).toEqual([4, 3, 3]);
    expect(ids(groups[0] ?? { items: [] })).toEqual(["item0", "item1", "item2", "item3"]);
    expect(ids(groups[2] ?? { items: [] })).toEqual(["item7", "item8", "item9"]);

    const manyLabels = assignTiers(items.slice(0, 2), ["S", "A", "B", "C"], {
      strategy: "quantile",
    });
    expect(manyLabels.map((group) => group.items.length)).toEqual([1, 1, 0, 0]);
  });

  it("assigns z-score standard deviation bands around mean mu", () => {
    const items = [
      ranked("high1", 1, 10),
      ranked("high2", 2, 10),
      ranked("middle", 3, 0),
      ranked("low1", 4, -10),
      ranked("low2", 5, -10),
    ];
    const groups = assignTiers(items, ["S", "A", "B", "C", "D"], { strategy: "z-score" });
    expect(groups.map((group) => group.items.length)).toEqual([2, 0, 1, 0, 2]);
    expect(ids(groups[0] ?? { items: [] })).toEqual(["high1", "high2"]);
    expect(ids(groups[2] ?? { items: [] })).toEqual(["middle"]);
    expect(ids(groups[4] ?? { items: [] })).toEqual(["low1", "low2"]);
  });

  it("places identical-mu items in the middle z-score tier", () => {
    const items = [ranked("a", 1, 5), ranked("b", 2, 5), ranked("c", 3, 5)];
    const groups = assignTiers(items, ["S", "A", "B", "C", "D"], { strategy: "z-score" });
    expect(groups.map((group) => group.items.length)).toEqual([0, 0, 3, 0, 0]);
  });

  it("preserves bucket assignments in bucket strategy", () => {
    const items = [
      ranked("love1", 1, 40, "Love"),
      ranked("like1", 2, 30, "Like"),
      ranked("unassigned", 3, 25, null),
      ranked("love2", 4, 20, "Love"),
    ];
    const groups = assignTiers(items, ["S", "A", "B", "C"], { strategy: "bucket" });
    expect(groups.map((group) => group.label)).toEqual(["Love", "Like", "Unassigned"]);
    expect(groups.map(ids)).toEqual([["love1", "love2"], ["like1"], ["unassigned"]]);
    expect(assignTiers([], ["S", "A"], { strategy: "bucket" })).toEqual([]);
  });

  it("returns empty labeled groups for an empty ranking", () => {
    expect(assignTiers([], ["S", "A"])).toEqual([
      { label: "S", items: [], minMu: null, maxMu: null },
      { label: "A", items: [], minMu: null, maxMu: null },
    ]);
  });

  it("does not mutate the input ranked items", () => {
    const items = [ranked("a", 1, 10), ranked("b", 2, 0)];
    const before = JSON.stringify(items);
    assignTiers(items, ["S", "A"], { strategy: "quantile" });
    expect(JSON.stringify(items)).toBe(before);
  });

  it("validates labels, strategies, and options", () => {
    const items = [ranked("a", 1, 10)];
    expect(() => assignTiers(items, [])).toThrow(ValidationError);
    expect(() => assignTiers(items, ["S", "S"])).toThrow(ValidationError);
    expect(() => assignTiers(items, [""])).toThrow(ValidationError);
    expect(() => assignTiers(items, ["S"], { strategy: "magic" as unknown as "quantile" })).toThrow(
      ValidationError,
    );
    expect(() => assignTiers(items, ["S"], { minTierSize: 0 })).toThrow(ValidationError);
    expect(() => assignTiers(items, ["S"], { minTierSize: 2 })).toThrow(ValidationError);
  });
});
