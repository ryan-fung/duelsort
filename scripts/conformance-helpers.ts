import type {
  ConvergenceStatus,
  DeepPartial,
  ItemId,
  RankedItem,
  RankingConfig,
  RankingSession,
  SessionSnapshot,
  TieringOptions,
} from "../src/index.js";

export type ConformanceAction =
  | { type: "recordComparison"; a: ItemId; b: ItemId; choice: string }
  | { type: "skipPair"; a: ItemId; b: ItemId }
  | { type: "assignBucket"; id: ItemId; bucket: string | null }
  | { type: "setBuckets"; assignments: Record<ItemId, string | null> }
  | { type: "excludeItem"; id: ItemId }
  | { type: "includeItem"; id: ItemId }
  | { type: "addItem"; id: ItemId; bucket?: string | null }
  | { type: "removeItem"; id: ItemId }
  | { type: "undo"; steps?: number }
  | { type: "reconfigure"; config: DeepPartial<RankingConfig> };

export interface TierRequest {
  labels: string[];
  options?: TieringOptions;
}

export interface ExpectedTierGroup {
  label: string;
  itemIds: string[];
  minMu: number | null;
  maxMu: number | null;
}

export interface ExpectedResult {
  ranking: RankedItem[];
  convergence: ConvergenceStatus;
  nextPair: { a: ItemId; b: ItemId } | null;
  tierGroups?: ExpectedTierGroup[][];
}

export interface ConformanceScenario {
  name: string;
  description: string;
  initial: SessionSnapshot;
  actions: ConformanceAction[];
  tierRequests?: TierRequest[];
  expected: ExpectedResult;
}

export interface ConformanceVectors {
  version: 1;
  tolerance: number;
  scenarios: ConformanceScenario[];
}

export function applyAction(session: RankingSession, action: ConformanceAction): void {
  switch (action.type) {
    case "recordComparison":
      session.recordComparison(action.a, action.b, action.choice);
      break;
    case "skipPair":
      session.skipPair(action.a, action.b);
      break;
    case "assignBucket":
      session.assignBucket(action.id, action.bucket);
      break;
    case "setBuckets":
      session.setBuckets(action.assignments);
      break;
    case "excludeItem":
      session.excludeItem(action.id);
      break;
    case "includeItem":
      session.includeItem(action.id);
      break;
    case "addItem":
      session.addItem(action.id, action.bucket ?? null);
      break;
    case "removeItem":
      session.removeItem(action.id);
      break;
    case "undo":
      session.undo(action.steps);
      break;
    case "reconfigure":
      session.reconfigure(action.config);
      break;
  }
}

export function captureExpected(
  session: RankingSession,
  tierRequests: readonly TierRequest[] = [],
): ExpectedResult {
  const result: ExpectedResult = {
    ranking: session.getRanking(),
    convergence: session.getConvergence(),
    nextPair: session.nextPair(),
  };
  if (tierRequests.length > 0) {
    result.tierGroups = tierRequests.map((request) =>
      session.getTiers(request.labels, request.options).map((group) => ({
        label: group.label,
        itemIds: group.items.map((item) => item.id),
        minMu: group.minMu,
        maxMu: group.maxMu,
      })),
    );
  }
  return result;
}
