import { describe, expect, it } from "vitest";
import type { RankingConfig } from "../src/index.js";
import { presets, RankingSession, Rng } from "../src/index.js";

const ITEM_COUNT = 15;
const ITEM_GAP = 4;
const VOTER_NOISE = 5;
const TIE_BAND = 2;
const LOT_BAND = 6;
const SESSION_SEED = 7;
const VOTER_SEED = SESSION_SEED + 1000;
const PAIR_SEED = SESSION_SEED + 2000;

const items = Array.from(
  { length: ITEM_COUNT },
  (_, index) => `item-${String(index + 1).padStart(2, "0")}`,
);
const trueSkill = new Map(items.map((id, index) => [id, (ITEM_COUNT - 1 - index) * ITEM_GAP]));

/** Deterministic noisy synthetic voter over the graded five-choice scale. */
function syntheticChoice(a: string, b: string, voter: Rng): string {
  const skillA = trueSkill.get(a);
  const skillB = trueSkill.get(b);
  if (skillA === undefined || skillB === undefined) {
    throw new Error("Unknown synthetic item");
  }
  const noise = (voter.next() + voter.next() + voter.next() + voter.next() - 2) * VOTER_NOISE;
  const difference = skillA - skillB + noise;
  if (difference > LOT_BAND) {
    return "a_lot";
  }
  if (difference > TIE_BAND) {
    return "a_slight";
  }
  if (difference > -TIE_BAND) {
    return "tie";
  }
  if (difference > -LOT_BAND) {
    return "b_slight";
  }
  return "b_lot";
}

function kendallTau(referenceOrder: readonly string[], estimatedOrder: readonly string[]): number {
  const estimatedRank = new Map(estimatedOrder.map((id, index) => [id, index]));
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < referenceOrder.length; i += 1) {
    const left = referenceOrder[i];
    if (left === undefined) {
      continue;
    }
    const leftRank = estimatedRank.get(left);
    if (leftRank === undefined) {
      throw new Error(`Missing item ${left} from ranking`);
    }
    for (let j = i + 1; j < referenceOrder.length; j += 1) {
      const right = referenceOrder[j];
      if (right === undefined) {
        continue;
      }
      const rightRank = estimatedRank.get(right);
      if (rightRank === undefined) {
        throw new Error(`Missing item ${right} from ranking`);
      }
      if (leftRank < rightRank) {
        concordant += 1;
      } else if (leftRank > rightRank) {
        discordant += 1;
      }
    }
  }
  return (concordant - discordant) / (concordant + discordant);
}

interface RunResult {
  comparisons: number;
  converged: boolean;
  tau: number;
  elapsedMs: number;
}

function runActive(config: RankingConfig): RunResult {
  const session = new RankingSession({ seed: SESSION_SEED, items, config });
  const voter = new Rng(VOTER_SEED);
  const started = performance.now();
  let comparisons = 0;

  for (;;) {
    const pair = session.nextPair();
    if (pair === null) {
      break;
    }
    session.recordComparison(pair.a, pair.b, syntheticChoice(pair.a, pair.b, voter));
    comparisons += 1;
    if (comparisons > 1000) {
      throw new Error("Active matchmaking failed to terminate");
    }
    if (session.getConvergence().isConverged) {
      break;
    }
  }

  const elapsedMs = performance.now() - started;
  const convergence = session.getConvergence();
  const ranking = session.getRanking().map((row) => row.id);
  return {
    comparisons,
    converged: convergence.isConverged,
    tau: kendallTau(items, ranking),
    elapsedMs,
  };
}

function runRandom(config: RankingConfig): RunResult {
  const session = new RankingSession({ seed: SESSION_SEED, items, config });
  const voter = new Rng(VOTER_SEED);
  const pairRng = new Rng(PAIR_SEED);
  const started = performance.now();
  let comparisons = 0;

  for (;;) {
    const firstIndex = pairRng.nextInt(items.length);

    let secondIndex = pairRng.nextInt(items.length - 1);
    if (secondIndex >= firstIndex) {
      secondIndex += 1;
    }
    const first = items[firstIndex];
    const second = items[secondIndex];
    if (first === undefined || second === undefined) {
      throw new Error("Invalid random pair");
    }
    session.recordComparison(first, second, syntheticChoice(first, second, voter));
    comparisons += 1;
    if (comparisons > 5000) {
      throw new Error("Random pairing failed to terminate");
    }
    if (session.getConvergence().isConverged) {
      break;
    }
  }

  const elapsedMs = performance.now() - started;
  const convergence = session.getConvergence();
  const ranking = session.getRanking().map((row) => row.id);
  return {
    comparisons,
    converged: convergence.isConverged,
    tau: kendallTau(items, ranking),
    elapsedMs,
  };
}

describe("fast seeded synthetic-voter sanity check", () => {
  it("converges faster than random pairing with high rank correlation", () => {
    const active = runActive(presets.quickAlbum);
    const random = runRandom(presets.quickAlbum);

    expect(active.converged).toBe(true);
    expect(active.tau).toBeGreaterThanOrEqual(0.85);
    expect(active.comparisons).toBeLessThan(random.comparisons);
    expect(active.elapsedMs).toBeLessThan(100);

    // Keep both deterministic runs visible in test output for regression triage.
    expect(active.comparisons).toBeGreaterThan(0);
    expect(random.converged).toBe(true);
  });
});
