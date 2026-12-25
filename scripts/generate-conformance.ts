import { mkdir, writeFile } from "node:fs/promises";
import type { RankingSessionOptions } from "../src/index.js";
import { presets, RankingSession, resolveConfig } from "../src/index.js";
import type {
  ConformanceAction,
  ConformanceScenario,
  ConformanceVectors,
  TierRequest,
} from "./conformance-helpers.js";
import { applyAction, captureExpected } from "./conformance-helpers.js";

const TOLERANCE = 1e-6;

function buildScenario(
  name: string,
  description: string,
  initialOptions: RankingSessionOptions,
  actions: ConformanceAction[],
  tierRequests: TierRequest[] = [],
): ConformanceScenario {
  const initialSession = new RankingSession(initialOptions);
  const initial = JSON.parse(JSON.stringify(initialSession.serialize())) as unknown;
  const session = RankingSession.deserialize(initial);
  for (const action of actions) {
    applyAction(session, action);
  }
  const expected = captureExpected(session, tierRequests);
  const scenario: ConformanceScenario = {
    name,
    description,
    initial: initialSession.serialize(),
    actions,
    expected,
  };
  if (tierRequests.length > 0) {
    scenario.tierRequests = tierRequests;
  }
  return scenario;
}

const scenarios: ConformanceScenario[] = [];

scenarios.push(
  buildScenario(
    "soft-bucket-small",
    "Small soft-bucket session with setBuckets, quick-bucket priors, mixed graded outcomes, a skip, and a re-assignment.",
    {
      seed: 101,
      config: resolveConfig({
        bucketing: { bucketOrder: ["Love", "Like", "Meh"] },
        matchmaking: { focusTopK: null },
      }),
      items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"],
    },
    [
      {
        type: "setBuckets",
        assignments: {
          alpha: "Love",
          beta: "Love",
          gamma: "Like",
          delta: "Meh",
          epsilon: null,
          zeta: "Like",
        },
      },
      { type: "recordComparison", a: "alpha", b: "beta", choice: "a_slight" },
      { type: "recordComparison", a: "gamma", b: "zeta", choice: "a_lot" },
      { type: "recordComparison", a: "alpha", b: "gamma", choice: "a_lot" },
      { type: "recordComparison", a: "beta", b: "delta", choice: "a_lot" },
      { type: "recordComparison", a: "delta", b: "epsilon", choice: "tie" },
      { type: "recordComparison", a: "epsilon", b: "zeta", choice: "b_slight" },
      { type: "skipPair", a: "beta", b: "zeta" },
      { type: "assignBucket", id: "zeta", bucket: "Love" },
    ],
    [{ labels: ["S", "A", "B", "C"], options: { strategy: "quantile" } }],
  ),
);

scenarios.push(
  buildScenario(
    "strict-bucket-tier-list",
    "Strict S/A/B tier list; comparisons stay inside buckets and ranking is grouped by bucket rank before mu.",
    {
      seed: 202,
      config: presets.strictTierList,
      items: ["s1", "s2", "s3", "a1", "a2", "a3", "b1", "b2"],
      buckets: {
        s1: "S",
        s2: "S",
        s3: "S",
        a1: "A",
        a2: "A",
        a3: "A",
        b1: "B",
        b2: "B",
      },
    },
    [
      { type: "recordComparison", a: "s1", b: "s2", choice: "a_slight" },
      { type: "recordComparison", a: "s2", b: "s3", choice: "a_lot" },
      { type: "recordComparison", a: "s1", b: "s3", choice: "a_lot" },
      { type: "recordComparison", a: "a1", b: "a2", choice: "a_lot" },
      { type: "recordComparison", a: "a2", b: "a3", choice: "tie" },
      { type: "recordComparison", a: "a1", b: "a3", choice: "a_lot" },
      { type: "recordComparison", a: "b1", b: "b2", choice: "b_lot" },
      { type: "recordComparison", a: "b1", b: "b2", choice: "b_lot" },
    ],
    [{ labels: ["S", "A", "B", "C"], options: { strategy: "bucket" } }],
  ),
);

scenarios.push(
  buildScenario(
    "undo-reconfigure-batch",
    "Undo removes the last comparisons, a new event reuses the deterministic sequence, and reconfigure replays history under a batch-refined model and heavier a_lot weight.",
    {
      seed: 303,
      config: resolveConfig({
        rating: { mode: "online", sigmaDecay: 1 },
        bucketing: { bucketOrder: ["High", "Medium", "Low"] },
        matchmaking: { maxPairRepeats: 5 },
      }),
      items: ["one", "two", "three", "four", "five"],
      buckets: { one: "High", two: "Medium", three: "Medium", four: "Low", five: null },
    },
    [
      { type: "recordComparison", a: "one", b: "two", choice: "a_lot" },
      { type: "recordComparison", a: "two", b: "three", choice: "a_slight" },
      { type: "recordComparison", a: "three", b: "four", choice: "b_lot" },
      { type: "recordComparison", a: "four", b: "five", choice: "tie" },
      { type: "skipPair", a: "one", b: "five" },
      { type: "undo" },
      { type: "undo" },
      { type: "recordComparison", a: "three", b: "four", choice: "a_lot" },
      {
        type: "reconfigure",
        config: {
          rating: { mode: "batch-refined", batchIterations: 4, sigmaDecay: 1.2 },
          choices: { a_lot: { weight: 2.0 } },
        },
      },
    ],
    [{ labels: ["S", "A", "B"], options: { strategy: "natural-breaks" } }],
  ),
);

const tiePairs: [string, string][] = [
  ["t1", "t2"],
  ["t1", "t3"],
  ["t1", "t4"],
  ["t2", "t3"],
  ["t2", "t4"],
  ["t2", "t5"],
  ["t3", "t4"],
  ["t3", "t5"],
  ["t4", "t5"],
];
const tieActions: ConformanceAction[] = tiePairs.map(([a, b]) => ({
  type: "recordComparison",
  a,
  b,
  choice: "tie",
}));
tieActions.push({ type: "skipPair", a: "t1", b: "t5" });

scenarios.push(
  buildScenario(
    "tie-heavy",
    "Every pair is tied or skipped; explicit ties resolve adjacent pairs, coverage is met, nextPair is null, and quantile tiers stay evenly sized.",
    {
      seed: 404,
      config: resolveConfig({
        bucketing: { bucketOrder: ["High", "Medium", "Low"] },
      }),
      items: ["t1", "t2", "t3", "t4", "t5"],
    },
    tieActions,
    [{ labels: ["S", "A", "B"], options: { strategy: "quantile" } }],
  ),
);

scenarios.push(
  buildScenario(
    "elo-excluded-custom-choice",
    "Elo rating model, custom choice weight, bucket assignment, exclusion, temporary add/remove, a permanent add, and a skip.",
    {
      seed: 505,
      config: resolveConfig({
        rating: { model: "elo", kFactor: 4, eloScale: 25 },
        bucketing: { bucketOrder: ["Hot", "Cold"] },
        choices: { smash: { scoreA: 0.9, weight: 1.5 } },
      }),
      items: ["e1", "e2", "e3", "e4"],
      buckets: { e1: "Hot", e2: "Hot", e3: "Cold", e4: null },
    },
    [
      { type: "recordComparison", a: "e1", b: "e2", choice: "smash" },
      { type: "recordComparison", a: "e2", b: "e3", choice: "b_slight" },
      { type: "assignBucket", id: "e4", bucket: "Hot" },
      { type: "excludeItem", id: "e3" },
      { type: "addItem", id: "temp", bucket: null },
      { type: "removeItem", id: "temp" },
      { type: "addItem", id: "e5", bucket: "Cold" },
      { type: "recordComparison", a: "e1", b: "e5", choice: "a_lot" },
      { type: "skipPair", a: "e2", b: "e5" },
    ],
    [{ labels: ["Gold", "Silver"], options: { strategy: "bucket" } }],
  ),
);

const vectors: ConformanceVectors = {
  version: 1,
  tolerance: TOLERANCE,
  scenarios,
};

await mkdir(new URL("../conformance/", import.meta.url), { recursive: true });
await writeFile(
  new URL("../conformance/vectors.json", import.meta.url),
  `${JSON.stringify(vectors, null, 2)}\n`,
  "utf8",
);

console.log(`Wrote ${scenarios.length} conformance scenarios to conformance/vectors.json`);
