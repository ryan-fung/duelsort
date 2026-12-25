import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import type { ItemId, RankedItem } from "../src/index.js";
import { cloneConfig, presets, RankingSession } from "../src/index.js";

const SAMPLE_ITEMS: ItemId[] = [
  "Alien",
  "Arrival",
  "Dune",
  "Heat",
  "Jaws",
  "Memento",
  "Parasite",
  "Ran",
  "Solaris",
  "Stalker",
  "Vertigo",
  "Whiplash",
];

const BUCKET_ORDER = ["Love", "Like", "Meh"];
const FINAL_TIER_LABELS = ["S", "A", "B", "C"];

const BUCKET_ANSWERS: Record<string, string | null> = {
  "1": "Love",
  l: "Love",
  love: "Love",
  "2": "Like",
  k: "Like",
  like: "Like",
  "3": "Meh",
  m: "Meh",
  meh: "Meh",
  "": null,
  skip: null,
  null: null,
};

const CHOICE_ANSWERS: Record<string, string> = {
  "1": "a_lot",
  "2": "a_slight",
  "3": "tie",
  "4": "b_slight",
  "5": "b_lot",
};

function progressBar(fraction: number, width = 24): string {
  const clamped = Math.min(1, Math.max(0, fraction));
  const filled = Math.round(clamped * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function printTierList(session: RankingSession): void {
  const tiers = session.getTiers(FINAL_TIER_LABELS);
  console.log("\nFinal tier list");
  console.log("───────────────");
  for (const tier of tiers) {
    const names =
      tier.items.length === 0 ? "(empty)" : tier.items.map((item) => item.id).join(", ");
    console.log(`${tier.label.padEnd(2)} │ ${names}`);
  }

  const ranking = session.getRanking();
  if (ranking.length > 0) {
    console.log("\nRanking");
    console.log("───────");
    for (const row of ranking) {
      console.log(
        `${String(row.rank).padStart(2)}. ${row.id.padEnd(10)} μ=${row.mu.toFixed(1).padStart(5)} σ=${row.sigma.toFixed(1)} comparisons=${row.comparisons}`,
      );
    }
  }
}

function rankLine(row: RankedItem): string {
  return `${row.id} (μ ${row.mu.toFixed(1)}, σ ${row.sigma.toFixed(1)})`;
}

async function main(): Promise<void> {
  const rl = createInterface({ input, output });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt: string): Promise<string> => {
    output.write(prompt);
    const next = await lines.next();
    if (next.done === true) {
      throw new Error("Input closed before the demo finished");
    }
    return next.value;
  };
  let finishedEarly = false;

  try {
    console.log("Tierwise CLI demo — rank 12 films in three stages\n");
    console.log("Stage 1 · Quick Bucket");
    console.log("Give each item a rough starting bucket, or press Enter to leave it unassigned.\n");

    const buckets: Record<ItemId, string | null> = {};
    for (const [index, item] of SAMPLE_ITEMS.entries()) {
      for (;;) {
        const answer = (
          await ask(
            `[${index + 1}/${SAMPLE_ITEMS.length}] ${item} — [1] Love  [2] Like  [3] Meh  [Enter] Unassigned: `,
          )
        )
          .trim()
          .toLowerCase();
        if (Object.hasOwn(BUCKET_ANSWERS, answer)) {
          buckets[item] = BUCKET_ANSWERS[answer] ?? null;
          break;
        }
        console.log("Please choose 1, 2, 3, or press Enter.");
      }
    }

    const config = cloneConfig(presets.quickAlbum);
    config.bucketing.bucketOrder = BUCKET_ORDER;
    // Slightly earlier stopping than quickAlbum's strict preset, for a snappier demo.
    config.convergence.separationThreshold = 0.75;
    config.convergence.targetConfidence = 0.8;
    const session = new RankingSession({
      seed: 2026,
      config,
      items: SAMPLE_ITEMS,
      buckets,
    });

    console.log("\nStage 2 · Graded Battles");
    console.log(
      "Pick the stronger side, or choose how slight the margin feels. Undo and skip are always available.\n",
    );

    for (;;) {
      const status = session.getConvergence();
      const bar = progressBar(status.progress);
      const percent = Math.round(status.progress * 100);
      const count = session.serialize().history.length;
      console.log(
        `${bar} ${String(percent).padStart(3)}%  confidence ${status.confidence.toFixed(2)}  ~${status.estimatedRemaining} left  comparisons ${count}`,
      );

      if (status.isConverged) {
        console.log("\nConverged — the adjacent pairs are separated and coverage is met.");
        break;
      }

      const pair = session.nextPair();
      if (pair === null) {
        console.log("\nNo unexhausted pairs remain; stopping with the current ranking.");
        break;
      }

      const ranking = session.getRanking();
      const rowA = ranking.find((row) => row.id === pair.a);
      const rowB = ranking.find((row) => row.id === pair.b);
      console.log(`\nA: ${rowA === undefined ? pair.a : rankLine(rowA)}`);
      console.log(`B: ${rowB === undefined ? pair.b : rankLine(rowB)}`);
      const answer = (
        await ask(
          "[1] A a lot  [2] A slight  [3] Tie  [4] B slight  [5] B a lot  [u] Undo  [s] Skip  [q] Finish > ",
        )
      )
        .trim()
        .toLowerCase();

      if (Object.hasOwn(CHOICE_ANSWERS, answer)) {
        const choice = CHOICE_ANSWERS[answer];
        if (choice !== undefined) {
          session.recordComparison(pair.a, pair.b, choice);
        }
        continue;
      }
      if (answer === "u") {
        console.log(session.undo() ? "Undid the last comparison." : "Nothing to undo.");
        continue;
      }
      if (answer === "s") {
        session.skipPair(pair.a, pair.b);
        console.log(`Skipped ${pair.a} vs ${pair.b}.`);
        continue;
      }
      if (answer === "q") {
        finishedEarly = true;
        break;
      }
      console.log("Unknown option. Enter 1-5, u, s, or q.");
    }

    if (finishedEarly) {
      console.log("\nStopping early at your request.");
    }
    printTierList(session);
  } finally {
    rl.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error && error.name === "AbortError") {
    console.log("\nCancelled.");
    return;
  }
  console.error(error);
  process.exitCode = 1;
});
