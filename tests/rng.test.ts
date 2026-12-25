import { describe, expect, it } from "vitest";
import { mulberry32, Rng } from "../src/index.js";

describe("Rng (Mulberry32)", () => {
  it("produces the same sequence for the same seed", () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const first = Array.from({ length: 8 }, () => a.next());
    const second = Array.from({ length: 8 }, () => b.next());

    expect(first).toEqual(second);
    expect(first.every((value) => value >= 0 && value < 1)).toBe(true);
  });

  it("produces different sequences for different seeds", () => {
    expect(new Rng(1).next()).not.toBe(new Rng(2).next());
  });

  it("exposes a step-function wrapper with identical output", () => {
    const step = mulberry32(12345);
    const rng = new Rng(12345);
    expect(step()).toBe(rng.next());
    expect(step()).toBe(rng.next());
  });

  it("returns bounded integers from nextInt", () => {
    const rng = new Rng(7);
    for (let i = 0; i < 200; i += 1) {
      const value = rng.nextInt(5);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(5);
    }
  });

  it("rejects invalid seeds and bounds", () => {
    expect(() => new Rng(Number.NaN)).toThrow(RangeError);
    expect(() => new Rng(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => new Rng(1).nextInt(0)).toThrow(RangeError);
    expect(() => new Rng(1).nextInt(1.5)).toThrow(RangeError);
  });
});
