import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  ConformanceVectors,
  ExpectedResult,
  ExpectedTierGroup,
} from "../scripts/conformance-helpers.js";
import { applyAction } from "../scripts/conformance-helpers.js";
import { RankingSession } from "../src/index.js";

const vectors = JSON.parse(
  readFileSync(new URL("../conformance/vectors.json", import.meta.url), "utf8"),
) as ConformanceVectors;

function expectClose(actual: number, expected: number, label: string): void {
  expect(Number.isFinite(actual), `${label} should be finite`).toBe(true);
  expect(Math.abs(actual - expected), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    vectors.tolerance,
  );
}

function compareTierGroups(
  actual: ExpectedTierGroup[],
  expected: ExpectedTierGroup[],
  label: string,
): void {
  expect(actual.length, `${label} length`).toBe(expected.length);
  for (const [index, expectedGroup] of expected.entries()) {
    const actualGroup = actual[index];
    expect(actualGroup, `${label}[${index}]`).toBeDefined();
    if (actualGroup === undefined) {
      continue;
    }
    expect(actualGroup.label, `${label}[${index}].label`).toBe(expectedGroup.label);
    expect(actualGroup.itemIds, `${label}[${index}].itemIds`).toEqual(expectedGroup.itemIds);
    if (expectedGroup.minMu === null) {
      expect(actualGroup.minMu).toBeNull();
    } else {
      expect(actualGroup.minMu).not.toBeNull();
      expectClose(actualGroup.minMu ?? Number.NaN, expectedGroup.minMu, `${label}[${index}].minMu`);
    }
    if (expectedGroup.maxMu === null) {
      expect(actualGroup.maxMu).toBeNull();
    } else {
      expect(actualGroup.maxMu).not.toBeNull();
      expectClose(actualGroup.maxMu ?? Number.NaN, expectedGroup.maxMu, `${label}[${index}].maxMu`);
    }
  }
}

function verifyExpected(session: RankingSession, expected: ExpectedResult, name: string): void {
  const ranking = session.getRanking();
  expect(ranking, `${name} ranking length`).toHaveLength(expected.ranking.length);
  for (const [index, expectedRow] of expected.ranking.entries()) {
    const actualRow = ranking[index];
    expect(actualRow, `${name} ranking[${index}]`).toBeDefined();
    if (actualRow === undefined) {
      continue;
    }
    expect(actualRow.id, `${name} ranking[${index}].id`).toBe(expectedRow.id);
    expect(actualRow.rank, `${name} ranking[${index}].rank`).toBe(expectedRow.rank);
    expect(actualRow.comparisons, `${name} ${expectedRow.id}.comparisons`).toBe(
      expectedRow.comparisons,
    );
    expect(actualRow.bucket, `${name} ${expectedRow.id}.bucket`).toBe(expectedRow.bucket);
    expectClose(actualRow.mu, expectedRow.mu, `${name} ${expectedRow.id}.mu`);
    expectClose(actualRow.sigma, expectedRow.sigma, `${name} ${expectedRow.id}.sigma`);
    expectClose(actualRow.ciLow, expectedRow.ciLow, `${name} ${expectedRow.id}.ciLow`);
    expectClose(actualRow.ciHigh, expectedRow.ciHigh, `${name} ${expectedRow.id}.ciHigh`);
  }

  const convergence = session.getConvergence();
  expect(convergence.isConverged, `${name} isConverged`).toBe(expected.convergence.isConverged);
  expect(convergence.estimatedRemaining, `${name} estimatedRemaining`).toBe(
    expected.convergence.estimatedRemaining,
  );
  expect(convergence.resolvedAdjacentPairs, `${name} resolvedAdjacentPairs`).toBe(
    expected.convergence.resolvedAdjacentPairs,
  );
  expect(convergence.totalAdjacentPairs, `${name} totalAdjacentPairs`).toBe(
    expected.convergence.totalAdjacentPairs,
  );
  expectClose(convergence.progress, expected.convergence.progress, `${name} progress`);
  expectClose(convergence.confidence, expected.convergence.confidence, `${name} confidence`);

  expect(session.nextPair(), `${name} nextPair`).toEqual(expected.nextPair);
}

describe("golden conformance vectors", () => {
  it("defines 3-5 deterministic scenarios with a 1e-6 tolerance", () => {
    expect(vectors.version).toBe(1);
    expect(vectors.tolerance).toBe(1e-6);
    expect(vectors.scenarios.length).toBeGreaterThanOrEqual(3);
    expect(vectors.scenarios.length).toBeLessThanOrEqual(5);
    const names = vectors.scenarios.map((scenario) => scenario.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("soft-bucket-small");
    expect(names).toContain("strict-bucket-tier-list");
    expect(names).toContain("undo-reconfigure-batch");
    expect(names).toContain("tie-heavy");
  });

  for (const scenario of vectors.scenarios) {
    it(`matches ${scenario.name}`, () => {
      const initial = JSON.parse(JSON.stringify(scenario.initial)) as unknown;
      const session = RankingSession.deserialize(initial);
      for (const action of scenario.actions) {
        applyAction(session, action);
      }
      verifyExpected(session, scenario.expected, scenario.name);

      if (scenario.expected.tierGroups !== undefined) {
        const requests = scenario.tierRequests;
        expect(requests, `${scenario.name} tierRequests`).toBeDefined();
        if (requests !== undefined) {
          expect(scenario.expected.tierGroups).toHaveLength(requests.length);
          for (const [index, request] of requests.entries()) {
            const expectedGroups = scenario.expected.tierGroups[index] ?? [];
            const actualGroups = session.getTiers(request.labels, request.options).map((group) => ({
              label: group.label,
              itemIds: group.items.map((item) => item.id),
              minMu: group.minMu,
              maxMu: group.maxMu,
            }));
            compareTierGroups(actualGroups, expectedGroups, `${scenario.name} tiers[${index}]`);
          }
        }
      } else {
        expect(
          scenario.tierRequests,
          `${scenario.name} should have no tierRequests`,
        ).toBeUndefined();
      }
    });
  }
});
