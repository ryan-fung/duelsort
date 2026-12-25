# Duelsort

[![CI](https://github.com/ryan-fung/duelsort/actions/workflows/ci.yml/badge.svg)](https://github.com/ryan-fung/duelsort/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodejs&logoColor=white)](https://nodejs.org/)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)

**Duelsort is a zero-dependency, strictly typed TypeScript ranking engine that turns quick buckets and a handful of graded pairwise choices into a defensible ranked list and auto-generated tiers — for any domain.**

It knows nothing about songs, players, films, or UI. Every item is an opaque `ItemId` string, every state object is plain JSON, and every random decision comes from a seeded Mulberry32 PRNG. That makes it equally at home in a web app, a CLI, a Redux store, or a future Swift, Python, or Rust port.

```text
                 ┌──────────────────────┐
  Stage 1        │   Quick Bucket       │  soft priors or a strict partition
  ──────────────▶│   Love / Like / Meh  │  unassigned + excluded are first-class
                 └──────────┬───────────┘
                            ▼
                 ┌──────────────────────┐
  Stage 2        │   Graded Battles     │  a_lot · a_slight · tie · b_slight · b_lot
  ──────────────▶│   Active matchmaker  │  closeness + uncertainty + coverage + cooldown
                 └──────────┬───────────┘
                            ▼
                 ┌──────────────────────┐
  Stage 3        │   Ranked List        │  mu, sigma, 95% CI, comparison counts
  ──────────────▶│   + Auto-Tiers       │  natural breaks · quantile · z-score · buckets
                 └──────────────────────┘
```

## Why Duelsort

- **Event-sourced and deterministic.** Ratings are derived by replaying bucket priors and comparison history. Undo, mid-session config re-tuning, and snapshot restore need no hidden caches.
- **Graded, not just binary.** The five built-in choices encode both direction and intensity; custom choices are supported through config.
- **Active, scalable matchmaking.** Exhaustive pair scoring for up to 200 active items, and seeded neighbor/sample generation for larger playlists.
- **Convergence meter built in.** Pairwise separation probabilities, an explicit tie/skip escape hatch, minimum coverage, progress, and an estimated remaining-question count.
- **Auto-tiering.** Turn `mu` estimates into clean tiers with Jenks natural breaks, quantile slices, z-score bands, or the user's quick-bucket assignments.
- **Plain JSON everywhere.** Snapshots, configs, and events contain no `Map`, `Set`, functions, or class instances, so the schema can be ported to other languages.
- **Pluggable core.** Swap the rating model (Bradley-Terry or Elo), matchmaker, or convergence estimator without changing session code.

## Installation

```bash
npm install duelsort
```

Requires Node.js 22 or newer (tested on Node 22, 24, and 26). The published package has **zero runtime dependencies** and ships ESM plus `.d.ts` declarations.

## Quickstart

```ts
import { presets, RankingSession } from "duelsort";

const session = new RankingSession({
  seed: 42,
  config: { ...presets.quickAlbum, bucketing: { ...presets.quickAlbum.bucketing, bucketOrder: ["Love", "Like", "Meh"] } },
  items: ["a", "b", "c", "d"],
  buckets: { a: "Love", b: "Like", c: "Meh", d: null },
});

while (!session.getConvergence().isConverged) {
  const pair = session.nextPair();
  if (pair === null) break;
  session.recordComparison(pair.a, pair.b, "a_slight"); // replace with the user's choice
}
console.log(session.getTiers(["S", "A", "B"]));
```

In a real app, collect `while (!converged)` with a prompt showing `pair.a` and `pair.b`; `recordComparison` accepts `"a_lot"`, `"a_slight"`, `"tie"`, `"b_slight"`, `"b_lot"`, or any custom choice defined in `config.choices`.

## Core Concepts

### 1. Quick buckets seed the priors

Pass bucket names from **highest to lowest** in `config.bucketing.bucketOrder`. Buckets are centered around `rating.initialMu`, so the middle bucket (and unassigned items) get the neutral prior:

```text
priorMu(bucketIndex) = initialMu + ((bucketCount - 1) / 2 - bucketIndex) * bucketSpacing * initialSigma
```

- Unassigned items receive `(initialMu, initialSigma)`.
- Bucketed items receive the spaced `mu` above and the slightly tighter `config.bucketing.bucketSigma`.
- In **soft** mode buckets only seed starting beliefs; ratings can drift across bucket boundaries and any two active items can meet.
- In **strict** mode the matchmaker only pairs items with the exact same bucket value, and `getRanking()` orders strictly by bucket rank first, then by `mu` inside each bucket. Unassigned (`null`) items form their own trailing group.
- Excluded items stay in `items` and the snapshot (so they can be restored), but are ignored by matchmaking, rankings, convergence, and tiers.

### 2. Graded comparisons

| Choice | `scoreA` | `weight` | Meaning |
| --- | ---: | ---: | --- |
| `a_lot` | 1.0 | 1.8 | A is clearly better |
| `a_slight` | 1.0 | 0.7 | A is slightly better |
| `tie` | 0.5 | 0.8 | Genuine tie |
| `b_slight` | 0.0 | 0.7 | B is slightly better |
| `b_lot` | 0.0 | 1.8 | B is clearly better |

A choice can be added or overridden with `config.choices`, for example `{ smash: { scoreA: 1, weight: 2.5 } }`. Counts treat `scoreA === 0.5` as a tie and any other score as a win for the side with the larger score.

The default rating model is a **graded Bayesian Bradley-Terry** model:

- Each item tracks a Gaussian belief `(mu, sigma)`; defaults are `mu = 25`, `sigma = 25/3`, `beta = 25/6`, `minSigma = 0.5`.
- With `c = sqrt(sigma_a^2 + sigma_b^2 + 2 * beta^2)`, expected win probability is `p = 1 / (1 + exp(-(mu_a - mu_b) / c))`.
- `mu` moves proportionally to `(sigma^2 / c) * weight * (scoreA - p)`.
- `sigma^2` shrinks by a Fisher-information factor `p * (1 - p) * weight` scaled by `sigmaDecay`, and is always clamped at `minSigma^2`.

`config.rating.mode` can be `"online"` (default) or `"batch-refined"`. Batch-refined mode runs an extra deterministic damped refinement pass over the history on top of the online replay. The pluggable `EloModel` uses graded Elo updates with `sigma = initialSigma / sqrt(1 + comparisons)` and a logistic `eloScale`.

### 3. Active matchmaking

`ActiveMatchmaker` scores every legal candidate pair (for `N <= 200`) or seeded neighborhoods plus under-compared samples (for `N > 200`):

```text
closeness      = closenessWeight  * 4 * p * (1 - p)
uncertainty    = uncertaintyWeight * (sigma_a + sigma_b) / (2 * initialSigma)
unplayed       = unplayedBonus * (count of items with 0 comparisons)
focusMultiplier = focusMultiplier when an item is in the top focusTopK + focusBoundaryWindow
cooldown       = -cooldownPenalty * (items appearing in the last cooldownWindow comparisons)
repeat         = -repeatPenalty * prior comparisons of this pair
total          = (closeness + uncertainty + unplayed) * focusMultiplier + cooldown + repeat
```

- Self-pairs and excluded items are never candidates.
- Strict mode requires `buckets[a] === buckets[b]`.
- Pairs explicitly tied, skipped, or compared `maxPairRepeats` times are exhausted. `selectNextPair` returns `null` only when no unexhausted legal pair remains.
- Large-set sampling is deterministic per derived state (`seed`, history length, skipped-pair count); `nextPair()` never advances hidden RNG state, so snapshots restore identically.
- Pair orientation is canonical (lexicographic by `ItemId`) for deterministic selection.

### 4. Convergence and early stopping

`getConvergence()` returns:

```ts
{
  progress: number;              // min(adjacent resolution, coverage) in [0, 1]
  isConverged: boolean;
  confidence: number;            // mean P(top > next) across adjacent pairs
  estimatedRemaining: number;    // heuristic question count; 0 when converged
  resolvedAdjacentPairs: number;
  totalAdjacentPairs: number;
}
```

- Active items are ranked (respecting strict bucket boundaries) and each adjacent pair is checked.
- A pair is resolved when `P(item_i > item_{i+1}) >= separationThreshold` (default `0.75`) **or** when the user explicitly tied or skipped that adjacent pair. This avoids infinite loops on genuine ties.
- Every active item must reach `minComparisonsPerItem` (default `2`), unless there are fewer than two active items.
- In strict mode, boundaries between different buckets are not counted as adjacent pairs.
- `estimatedRemaining` grows with unresolved separation gaps and coverage deficits and is intended as a progress-bar heuristic, not a guarantee.

### 5. Undo, reconfigure, and snapshots

- `undo(steps = 1)` removes the last comparison events and returns whether anything was removed. Skips, bucket edits, and exclusions are current snapshot state and are not reverted by `undo()`.
- `reconfigure(partialConfig)` deep-merges and validates the new config, then replays the existing history under it. It is atomic: invalid configs or removing a bucket that is still assigned throw `ValidationError` without changing the session.
- Event IDs generated by the session use the deterministic `cmp-N` sequence. Session comparisons omit timestamps for reproducibility; optional timestamps already present in a snapshot are preserved.
- Duplicate item IDs throw `ValidationError` on creation or `addItem` (the library does not silently deduplicate).

## Usage

### Session API

```ts
const session = new RankingSession({
  seed: 42,
  config: { /* DeepPartial<RankingConfig> */ },
  items: ["a", "b", "c"],
  buckets: { a: "S", b: "A", c: null },
});

session.setBuckets({ a: "S", b: "B" });
session.assignBucket("c", "A");
session.excludeItem("b");
session.includeItem("b");
session.addItem("d", "B");
session.removeItem("d"); // also purges history/skips that referenced d

const pair = session.nextPair(); // { a, b } | null
if (pair !== null) {
  session.recordComparison(pair.a, pair.b, "a_slight");
}
session.skipPair("a", "b");
session.undo(); // true if a comparison was removed

session.reconfigure({ convergence: { separationThreshold: 0.8 } });

const ranking = session.getRanking();
const status = session.getConvergence();
const tiers = session.getTiers(["S", "A", "B", "C"]);
const snapshot = session.serialize();
```

`RankedItem` includes `id`, `rank`, `mu`, `sigma`, `ciLow`, `ciHigh` (`mu ± 1.96 * sigma`), `comparisons`, and `bucket`. Excluded items are omitted.

Unknown item IDs, self-comparisons, unknown choices, unknown buckets, and corrupt snapshots throw the typed `ValidationError`.

### Persistence

```ts
import { RankingSession, ValidationError } from "duelsort";

const json = JSON.stringify(session.serialize());
const restored = RankingSession.deserialize(JSON.parse(json));

// Rankings, convergence, tiers, and next-pair predictions are identical.
if (JSON.stringify(restored.getRanking()) !== JSON.stringify(session.getRanking())) {
  throw new Error("unexpected replay mismatch");
}
```

`SessionSnapshot` is versioned (`version: 1`) and contains only plain JSON:

```ts
{
  version: 1,
  seed,
  config,
  items,
  buckets,
  excluded,
  history,
  skippedPairs,
}
```

`deserialize` validates the schema, config, item/bucket consistency, history events, choice names, and skipped pairs. Corrupt data raises `ValidationError`.

### Auto-tiering

```ts
const tiers = session.getTiers(["S", "A", "B", "C"], { strategy: "natural-breaks" });
```

`assignTiers(rankedItems, tierLabels, options)` is also exported as a pure helper. Tier labels are ordered highest to lowest.

| Strategy | Behaviour |
| --- | --- |
| `"natural-breaks"` (default) | Optimal 1D k-means / Jenks partition of `mu` into up to `tierLabels.length` clusters. Optional `minTierSize` caps cluster count when there are too few items. |
| `"quantile"` | Contiguous ranked-list slices with sizes as even as possible; top tiers take the remainder. |
| `"z-score"` | Standard-deviation bands around mean `mu`, using normal-quantile cut points so middle tiers are balanced. Identical `mu` values land in the middle tier. |
| `"bucket"` | Groups by each item's existing `bucket` value in ranked-list order; labels are the bucket names (or `"Unassigned"`), and `tierLabels` is ignored. |

Empty tiers are returned with `minMu: null`, `maxMu: null`. Duplicate/empty labels, unknown strategies, and invalid `minTierSize` throw `ValidationError`.

### Batch-refined and Elo models

```ts
import { cloneConfig, RankingSession, presets } from "duelsort";

const batchConfig = cloneConfig(presets.balanced);
batchConfig.rating.mode = "batch-refined";
batchConfig.rating.batchIterations = 4;

const batchSession = new RankingSession({ config: batchConfig, items: ["a", "b", "c"] });

const eloConfig = cloneConfig(presets.balanced);
eloConfig.rating.model = "elo";
eloConfig.rating.kFactor = 4;
eloConfig.rating.eloScale = 25;
const eloSession = new RankingSession({ config: eloConfig, items: ["a", "b", "c"] });
```

Counters (`comparisons`, `wins`, `losses`, `ties`) are still derived from history under both models.

## Configuration & Presets

Use `resolveConfig(partial)` to deep-merge over defaults with validation, `validateConfig(full)` to validate an unknown value, `mergeConfig(base, partial)` to merge over an existing config, and `cloneConfig(config)` for an explicit JSON-safe copy. `defaultConfig` and every `presets.*` object are deeply frozen.

| Preset | Best for | Bucketing | Rating tuning | Convergence | Matchmaking highlights |
| --- | --- | --- | --- | --- | --- |
| `balanced` | General default | soft | Bradley-Terry defaults (`beta 25/6`, `sigmaDecay 1`) | threshold `0.75`, target `0.80`, min comparisons `2` | default weights, focus off, cooldown window `2` |
| `quickAlbum` | 8–25 items, fast convergence | soft, `bucketSigma 6.5` | Bradley-Terry `beta 0.75`, `sigmaDecay 1.5` | threshold `0.80`, target `0.85`, min comparisons `2` | closeness `5`, repeat penalty `0.15`, cooldown penalty `0.3`, `maxPairRepeats 40`, focus off |
| `largePlaylist` | 50–300 items | soft | Bradley-Terry `sigmaDecay 1.1` | threshold `0.75`, target `0.80`, min comparisons `1` | uncertainty `1.4`, unplayed bonus `4`, `focusTopK 25` with boundary window `3`, random sample `24` |
| `strictTierList` | S/A/B/C/D player tier lists | **strict** | Bradley-Terry defaults | defaults | default weights, focus off |

Every numeric weight is tuneable through `DeepPartial<RankingConfig>`:

```ts
const config = resolveConfig({
  rating: { beta: 3, sigmaDecay: 1.2, mode: "batch-refined" },
  bucketing: { mode: "soft", bucketOrder: ["A", "B", "C"], bucketSpacing: 1.5, bucketSigma: 6 },
  matchmaking: {
    closenessWeight: 1,
    uncertaintyWeight: 0.75,
    unplayedBonus: 2.5,
    focusTopK: null,
    focusBoundaryWindow: 2,
    focusMultiplier: 1.35,
    cooldownWindow: 2,
    cooldownPenalty: 2.5,
    repeatPenalty: 2.5,
    tiePenalty: 8,
    skipPenalty: 5,
    maxPairRepeats: 2,
    candidateNeighborCount: 16,
    randomSampleSize: 16,
  },
  convergence: { separationThreshold: 0.75, targetConfidence: 0.8, minComparisonsPerItem: 2 },
  choices: { smash: { scoreA: 1, weight: 3 } },
});
```

`tiePenalty` and `skipPenalty` document the heavy penalty intent for resolved pairs; in this implementation explicit ties and skips are treated as exhausted so they can never outrank fresh pairs and all-tie/all-skip sessions terminate.

## Extensibility

### Custom `RatingModel`

```ts
import { RankingSession } from "duelsort";
import type { Rating, RatingModel } from "duelsort";

class MarginModel implements RatingModel {
  initialRating(mu = 25, sigma = 5): Rating {
    return { mu, sigma, comparisons: 0, wins: 0, losses: 0, ties: 0 };
  }

  update(a: Rating, b: Rating, scoreA: number, weight: number): [Rating, Rating] {
    const delta = weight * (scoreA - 0.5) * 2;
    const tie = scoreA === 0.5;
    const aWon = scoreA > 0.5;
    return [
      { ...a, mu: a.mu + delta, comparisons: a.comparisons + 1, wins: a.wins + (tie ? 0 : aWon ? 1 : 0), losses: a.losses + (tie ? 0 : aWon ? 0 : 1), ties: a.ties + (tie ? 1 : 0) },
      { ...b, mu: b.mu - delta, comparisons: b.comparisons + 1, wins: b.wins + (tie ? 0 : aWon ? 0 : 1), losses: b.losses + (tie ? 0 : aWon ? 1 : 0), ties: b.ties + (tie ? 1 : 0) },
    ];
  }

  winProbability(a: Rating, b: Rating): number {
    return 1 / (1 + Math.exp(-(a.mu - b.mu) / 5));
  }

  // Optional: recomputeAll(ratings, context, iterations) for batch-refined mode.
}

const session = new RankingSession({ items: ["a", "b"], ratingModel: new MarginModel() });
```

Pass a model via the runtime `ratingModel` option, implement `initialRating`, `update`, and `winProbability`, and update the outcome counters in `update`. `recomputeAll` is optional. Custom models, matchmakers, and estimators are runtime objects and are **not** serialized; `deserialize()` constructs defaults from the snapshot config, so use config-selectable models when snapshots must restore custom behaviour.

### Custom `Matchmaker`

```ts
import type { EngineState, Matchmaker, PairSelection } from "duelsort";
import { RankingSession } from "duelsort";

const leftToRight: Matchmaker = {
  selectNextPair(state: EngineState): PairSelection | null {
    const active = state.items.filter((id) => !state.excluded.includes(id));
    if (active.length < 2) return null;
    const [a, b] = active;
    return a !== undefined && b !== undefined ? { a, b } : null;
  },
};

const session = new RankingSession({ items: ["a", "b", "c"], matchmaker: leftToRight });
```

The pure primitives are exported for state-library integrations: call `session.getState()` to get an `EngineState`, or `createActiveMatchmaker().selectNextPair(state)` and `estimateConvergence(state)` directly. A custom convergence estimator can be supplied with the `convergenceEstimator` option.

## Cross-Language Porting

[`conformance/vectors.json`](conformance/vectors.json) contains golden scenarios for port verification:

1. `soft-bucket-small` — soft buckets, `setBuckets`, graded outcomes, skip, re-assignment, quantile tiers.
2. `strict-bucket-tier-list` — strict S/A/B partition ordering, tie outcome, bucket tiering.
3. `undo-reconfigure-batch` — undo steps, deterministic event id reuse, batch-refined replay, choice-weight override.
4. `tie-heavy` — all pairs tied or skipped; convergence resolves through explicit ties and matchmaking returns `null`.
5. `elo-excluded-custom-choice` — Elo model, custom choice, exclusion, add/remove, skip, bucket tiering.

Each scenario stores a full initial `SessionSnapshot`, an ordered action list, optional tier requests, and expected final `RankedItem` values (`mu`, `sigma`, `ciLow`, `ciHigh`, counts, rank, bucket), convergence status, next pair, and tier groups. [`tests/conformance.test.ts`](tests/conformance.test.ts) verifies every numeric result within `1e-6`.

Notes for ports:

- Follow the same tie-breaks: rank by `mu` descending then `ItemId` lexicographically; in strict mode by bucket index first. Candidate pairs are canonicalized lexicographically.
- Pairs with `N <= 200` use the exhaustive path and need no PRNG. The large-set path derives its per-call seed from `seed`, history length, and skipped-pair count using the 32-bit mix in [`src/matchmaking/active.ts`](src/matchmaking/active.ts), then runs Mulberry32.
- Session-generated event IDs are `cmp-(history.length + 1)`, incrementing past any existing collision. Timestamps are omitted unless already present in a snapshot.
- Regenerate the vectors after intentional behavioural changes with `npm run conformance:generate`, then review the diff carefully. Conformance numbers are a contract for ports.

## Development

```bash
npm install
npm run demo                 # interactive 12-item terminal ranker
npm test                     # unit, edge-case, conformance, and sanity tests
npm run typecheck            # tsc --noEmit (strict + exactOptional + noUncheckedIndexedAccess)
npm run lint                 # Biome lint + format check
npm run format               # apply Biome formatting
npm run build                # ESM + declarations + zero-runtime-dependency verification
npm run conformance:generate # rebuild conformance/vectors.json from the engine
```

CI runs on Node.js 22, 24, and 26 for every pull request and every push to `main`: `npm ci`, lint/format, strict typecheck, full tests including conformance vectors and the fast seeded sanity check, and build verification. The build script asserts that `package.json` declares no runtime `dependencies` and that ESM and declaration artifacts exist.

For local development, [`.nvmrc`](.nvmrc) pins Node `26.15.1` and `packageManager` pins npm `12.2.3`. If you use `fnm`, run `fnm use` before `npm ci`.

The repository follows Conventional Commits and develops milestones on feature branches with pull requests; `main` is kept releasable.

## License & Attribution

Licensed under the **Apache License, Version 2.0**. See [`LICENSE`](LICENSE) for the full license text, including the express patent grant.

Duelsort is copyright 2026 Ryan Fung. Downstream distributions that include or derive from Duelsort must retain the [`NOTICE`](NOTICE) file and its attribution/copyright notices, as required by Apache-2.0. The license permits personal, open-source, and commercial use.
