// The drawing maths for the line chart, kept apart from React so it can be
// tested on its own. A missing value (null) is "nothing to measure", never 0.

type Value = number | null | undefined;
const missing = (v: Value): v is null | undefined => v === null || v === undefined;

/**
 * An SVG path through the values. A missing value lifts the pen, so the
 * line breaks into a gap instead of dropping to zero.
 */
export function linePath(values: Value[], x: (i: number) => number, y: (v: number) => number): string {
  let d = "";
  let penDown = false;
  values.forEach((v, i) => {
    if (missing(v)) {
      penDown = false;
      return;
    }
    d += `${penDown ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    penDown = true;
  });
  return d;
}

/** Points with no neighbour on either side: a path can't show them, so they get a dot. */
export function lonePoints(values: Value[]): number[] {
  return values.flatMap((v, i) => (!missing(v) && missing(values[i - 1]) && missing(values[i + 1]) ? [i] : []));
}
