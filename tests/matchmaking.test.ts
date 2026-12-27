import { describe, expect, it } from "vitest";
import type { EngineState, ItemId, Rating } from "../src/index.js";
import { createActiveMatchmaker, resolveConfig, seedBucketPriors } from "../src/index.js";
import { event, makeState, neutralRating } from "./helpers.js";

const matchmaker = createActiveMatchmaker();

function pairOf(state: EngineState): [string, string] | null {
  const selected = matchmaker.selectNextPair(state);
  return selected === null ? null : [selected.a, selected.b];
}

function equalRatings(items: ItemId[], comparisonCount = 5): Record<ItemId, Rating> {
  const ratings: Record<ItemId, Rating> = {};
  for (const item of items) {
    ratings[item] = neutralRating(25, 5, comparisonCount);
  }
  return ratings;
}

describe("ActiveMatchmaker", () => {
  it("returns null with fewer than two active items", () => {
    expect(pairOf(makeState({ items: [] }))).toBeNull();
    expect(pairOf(makeState({ items: ["a"] }))).toBeNull();
    expect(pairOf(makeState({ items: ["a", "b"], excluded: ["a"] }))).toBeNull();
    expect(pairOf(makeState({ items: ["a", "b"], excluded: ["a", "b"] }))).toBeNull();
  });

  it("selects a deterministic canonical pair with a score breakdown", () => {
    const state = makeState({ items: ["c", "a", "b"] });
    const first = matchmaker.selectNextPair(state);
    const second = matchmaker.selectNextPair(state);

    expect(first).toEqual(second);
    expect(first).not.toBeNull();
    expect(first?.a).toBeDefined();
    expect(first?.b).toBeDefined();
    if (first !== null) {
      expect(first.a < first.b).toBe(true);
      expect(["a", "b", "c"]).toContain(first.a);
      expect(["a", "b", "c"]).toContain(first.b);
      expect(first.a).not.toBe(first.b);
    }
    expect(first?.reason).toBeDefined();
    expect(first?.reason?.total).toBeGreaterThan(0);
    expect(Number.isFinite(first?.reason?.closeness)).toBe(true);
    expect(first?.reason?.focusMultiplier).toBe(1);
    expect(first?.reason?.cooldownPenalty).toBe(0);
    expect(first?.reason?.repeatPenalty).toBe(0);
  });

  it("never pairs excluded items", () => {
    const state = makeState({ items: ["a", "b", "c"], excluded: ["a", "c"] });
    expect(pairOf(state)).toBeNull();
    const state2 = makeState({ items: ["a", "b", "c"], excluded: ["a"] });
    expect(pairOf(state2)).toEqual(["b", "c"]);
  });

  it("restricts strict mode to items in the same bucket", () => {
    const state = makeState({
      items: ["s1", "a1", "a2", "n1"],
      buckets: { s1: "S", a1: "A", a2: "A", n1: null },
      config: { bucketing: { mode: "strict" } },
    });
    const selected = matchmaker.selectNextPair(state);
    expect([selected?.a, selected?.b].sort()).toEqual(["a1", "a2"]);

    const lonely = makeState({
      items: ["s1", "a1", "n1"],
      buckets: { s1: "S", a1: "A", n1: null },
      config: { bucketing: { mode: "strict" } },
    });
    expect(pairOf(lonely)).toBeNull();
  });

  it("pairs unassigned items with each other in strict mode", () => {
    const state = makeState({
      items: ["a", "b", "c"],
      buckets: { a: "S", b: null, c: null },
      config: { bucketing: { mode: "strict" } },
    });
    const selected = matchmaker.selectNextPair(state);
    expect([selected?.a, selected?.b].sort()).toEqual(["b", "c"]);
  });

  it("prefers closely rated opponents", () => {
    const items = ["close1", "close2", "far"];
    const ratings: Record<ItemId, Rating> = {
      close1: neutralRating(25, 5, 5),
      close2: neutralRating(24, 5, 5),
      far: neutralRating(0, 5, 5),
    };
    const state = makeState({ items, ratingOverrides: ratings });
    expect(pairOf(state)).toEqual(["close1", "close2"]);
  });

  it("adds a strong bonus for items that have never been compared", () => {
    const items = ["a", "b", "c", "d"];
    const state = makeState({
      items,
      ratingOverrides: {
        a: { sigma: 5, comparisons: 5 },
        b: { sigma: 5, comparisons: 5 },
        c: { sigma: 5, comparisons: 0 },
        d: { sigma: 5, comparisons: 5 },
      },
    });
    const selected = matchmaker.selectNextPair(state);
    expect([selected?.a, selected?.b]).toContain("c");
  });

  it("penalizes items seen in the cooldown window", () => {
    const items = ["a", "b", "c", "d", "e"];
    const history = [event("e1", "a", "b"), event("e2", "a", "c")];
    const base = {
      items,
      history,
      ratingOverrides: equalRatings(items),
    };
    const cooled = matchmaker.selectNextPair(makeState(base));
    expect([cooled?.a, cooled?.b].sort()).toEqual(["d", "e"]);
    expect(cooled?.reason?.cooldownPenalty).toBe(0);

    const noCooldown = matchmaker.selectNextPair(
      makeState({ ...base, config: { matchmaking: { cooldownWindow: 0 } } }),
    );
    expect([noCooldown?.a, noCooldown?.b].sort()).not.toEqual(["d", "e"]);
  });

  it("penalizes pairs that were already compared", () => {
    const items = ["a", "b", "c", "d"];
    const base = {
      items,
      history: [event("e1", "a", "b")],
      ratingOverrides: equalRatings(items, 1),
      config: { matchmaking: { cooldownWindow: 0 } },
    };
    const defaultState = makeState(base);
    const selected = matchmaker.selectNextPair(defaultState);
    expect([selected?.a, selected?.b].sort()).not.toEqual(["a", "b"]);
    expect(selected?.reason?.repeatPenalty).toBe(0);

    const penaltyState = makeState({
      items: ["a", "b"],
      history: [event("e1", "a", "b")],
      config: { matchmaking: { cooldownWindow: 0 } },
    });
    const penalized = matchmaker.selectNextPair(penaltyState);
    const noRepeatPenalty = matchmaker.selectNextPair(
      makeState({
        items: ["a", "b"],
        history: [event("e1", "a", "b")],
        config: { matchmaking: { cooldownWindow: 0, repeatPenalty: 0 } },
      }),
    );
    expect(penalized?.reason?.repeatPenalty).toBeLessThan(0);
    expect(noRepeatPenalty?.reason?.repeatPenalty).toBeCloseTo(0, 12);
    expect(noRepeatPenalty?.reason?.total).toBeGreaterThan(
      penalized?.reason?.total ?? Number.POSITIVE_INFINITY,
    );
  });

  it("allows a decisive pair to repeat until maxPairRepeats", () => {
    const once = makeState({
      items: ["a", "b"],
      history: [event("e1", "a", "b")],
    });
    const selected = matchmaker.selectNextPair(once);
    expect(selected?.a).toBe("a");
    expect(selected?.b).toBe("b");
    expect(selected?.reason?.repeatPenalty).toBeLessThan(0);

    const twice = makeState({
      items: ["a", "b"],
      history: [event("e1", "a", "b"), event("e2", "a", "b")],
    });
    expect(pairOf(twice)).toBeNull();
  });

  it("exhausts explicitly tied or skipped pairs", () => {
    const tied = makeState({
      items: ["a", "b"],
      history: [event("e1", "a", "b", "tie")],
    });
    expect(pairOf(tied)).toBeNull();

    const skipped = makeState({
      items: ["a", "b"],
      skippedPairs: [["b", "a"]],
    });
    expect(pairOf(skipped)).toBeNull();

    const allTied = makeState({
      items: ["a", "b", "c"],
      history: [
        event("e1", "a", "b", "tie"),
        event("e2", "a", "c", "tie"),
        event("e3", "b", "c", "tie"),
      ],
    });
    expect(pairOf(allTied)).toBeNull();

    const allSkipped = makeState({
      items: ["a", "b", "c"],
      skippedPairs: [
        ["a", "b"],
        ["a", "c"],
        ["b", "c"],
      ],
    });
    expect(pairOf(allSkipped)).toBeNull();
  });

  it("treats custom choices with scoreA 0.5 as ties", () => {
    const config = resolveConfig({
      choices: { draw: { scoreA: 0.5, weight: 1 } },
    });
    const state = makeState({
      items: ["a", "b"],
      history: [event("e1", "a", "b", "draw")],
      config,
    });
    expect(pairOf(state)).toBeNull();
  });

  it("applies the optional top-K focus multiplier", () => {
    const items = ["a", "b", "c", "d"];
    const ratings: Record<ItemId, Rating> = {
      a: neutralRating(5, 5, 5),
      b: neutralRating(0, 5, 5),
      c: neutralRating(-1, 5, 5),
      d: neutralRating(-2, 5, 5),
    };
    const base = {
      items,
      ratingOverrides: ratings,
      config: {
        rating: { beta: 1 },
        matchmaking: { uncertaintyWeight: 0, unplayedBonus: 0 },
      },
    };
    const noFocus = matchmaker.selectNextPair(makeState(base));
    expect([noFocus?.a, noFocus?.b].sort()).toEqual(["b", "c"]);

    const focused = matchmaker.selectNextPair(
      makeState({
        ...base,
        config: {
          ...base.config,
          matchmaking: {
            uncertaintyWeight: 0,
            unplayedBonus: 0,
            focusTopK: 1,
            focusBoundaryWindow: 0,
            focusMultiplier: 10,
          },
        },
      }),
    );
    expect([focused?.a, focused?.b].sort()).toEqual(["a", "b"]);
    expect(focused?.reason?.focusMultiplier).toBe(10);
  });

  it("scales to large candidate sets deterministically and quickly", () => {
    const items = Array.from(
      { length: 220 },
      (_, index) => `item-${String(index).padStart(3, "0")}`,
    );
    const state = makeState({ items, seed: 99 });
    const started = performance.now();
    const first = matchmaker.selectNextPair(state);
    const elapsed = performance.now() - started;
    const second = matchmaker.selectNextPair(state);

    expect(first).not.toBeNull();
    expect(first).toEqual(second);
    expect(first?.a).not.toBe(first?.b);
    expect(elapsed).toBeLessThan(100);

    const strictItems = [...items, ...Array.from({ length: 30 }, (_, i) => `g-${i}`)];
    const buckets: Record<string, string | null> = {};
    for (const id of items) {
      buckets[id] = "A";
    }
    for (let i = 0; i < 30; i += 1) {
      buckets[`g-${i}`] = "B";
    }
    const strictState: EngineState = {
      ...makeState({
        items: strictItems,
        buckets,
        config: { bucketing: { mode: "strict" } },
      }),
      seed: 3,
    };
    const strictPair = matchmaker.selectNextPair(strictState);
    expect(strictPair).not.toBeNull();
    expect(strictState.buckets[strictPair?.a ?? ""]).toBe(strictState.buckets[strictPair?.b ?? ""]);
  });

  it("uses seeded randomness when scaling under-compared sampling", () => {
    const items = Array.from({ length: 230 }, (_, index) => `id-${String(index).padStart(3, "0")}`);
    const priors = seedBucketPriors(items, {}, resolveConfig());
    expect(Object.keys(priors)).toHaveLength(230);
    const state = makeState({ items, seed: 7 });
    expect(matchmaker.selectNextPair(state)).toEqual(matchmaker.selectNextPair(state));
  });

  it("breaks equal-score ties with seeded randomness instead of lexicographic order", () => {
    const items = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"];
    const defaultState = makeState({ items });
    const defaultPair = pairOf(defaultState);

    expect(defaultPair).not.toBeNull();
    expect(defaultPair).not.toEqual(["alice", "bob"]);
    expect(pairOf(makeState({ items }))).toEqual(defaultPair);

    const otherSeedPair = pairOf(makeState({ items, seed: 2 }));
    expect(otherSeedPair).not.toEqual(defaultPair);
  });

  it("uses initialOrder to prioritize leading items with focusTopK", () => {
    const items = ["alpha", "beta", "gamma", "delta"];
    const config = {
      matchmaking: {
        focusTopK: 2,
        focusBoundaryWindow: 0,
        focusMultiplier: 10,
      },
    };
    const ordered = makeState({
      items,
      initialOrder: ["delta", "gamma"],
      config,
    });
    const selected = matchmaker.selectNextPair(ordered);
    expect([selected?.a, selected?.b].sort()).toEqual(["delta", "gamma"]);
    expect(selected?.reason?.focusMultiplier).toBe(10);

    const singleFocus = makeState({
      items,
      initialOrder: ["delta", "gamma"],
      config: {
        matchmaking: {
          focusTopK: 1,
          focusBoundaryWindow: 0,
          focusMultiplier: 10,
        },
      },
    });
    const focused = matchmaker.selectNextPair(singleFocus);
    expect([focused?.a, focused?.b].sort()).toEqual(["delta", "gamma"]);
    expect(focused?.reason?.focusMultiplier).toBe(10);
  });

  it("prioritizes initialOrder leading pairs without focusTopK", () => {
    const state = makeState({
      items: ["alpha", "beta", "gamma", "delta"],
      initialOrder: ["gamma", "delta"],
    });
    expect(pairOf(state)).toEqual(["delta", "gamma"]);
  });
});
