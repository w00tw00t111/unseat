import { describe, expect, it } from "vitest";
import { linePath, lonePoints } from "./geometry";

const x = (i: number) => i * 10;
const y = (v: number) => 100 - v;

describe("linePath", () => {
  it("joins values with lines", () => {
    expect(linePath([1, 2, 3], x, y)).toBe("M0.0,99.0L10.0,98.0L20.0,97.0");
  });

  it("breaks the line at a missing value instead of drawing it as 0", () => {
    const d = linePath([5, null, 7, 8], x, y);
    expect(d).toBe("M0.0,95.0M20.0,93.0L30.0,92.0");
    // Nothing is drawn at the baseline (y = 100) for the gap.
    expect(d).not.toContain(",100.0");
  });

  it("still draws a real 0", () => {
    expect(linePath([0, 4], x, y)).toBe("M0.0,100.0L10.0,96.0");
  });

  it("draws nothing when every value is missing", () => {
    expect(linePath([null, undefined, null], x, y)).toBe("");
  });
});

describe("lonePoints", () => {
  it("finds values with a gap on both sides, including at the ends", () => {
    expect(lonePoints([3, null, 4, null, null, 5, 6, null, 7])).toEqual([0, 2, 8]);
    expect(lonePoints([null, 0, null])).toEqual([1]);
    expect(lonePoints([1, 2])).toEqual([]);
  });
});
