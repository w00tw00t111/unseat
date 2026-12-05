// Chart colours for reports, as CSS variables on the page wrapper.
//
// Four categorical hues in a fixed order (blue, orange, aqua, yellow), each
// stepped separately for light and dark mode and checked as a set for
// colour-blind separation against each card surface. A fifth series is
// never a new hue: it folds into "Other", drawn in a quiet grey.
//
// In light mode orange, aqua and yellow are under 3:1 against the card, so
// every chart also names its series in a legend, labels line ends where
// they don't collide, and has a table view.
export const CHART_COLORS = [
  "[--series-1:#257de0] [--series-2:#f47230] [--series-3:#00b894] [--series-4:#f2a600] [--series-other:#a3a6ad]",
  "dark:[--series-1:#338ced] dark:[--series-2:#e76624] dark:[--series-3:#00a888] dark:[--series-4:#d28e05] dark:[--series-other:#5f636b]",
].join(" ");

/** The colour of the nth series (0-based); "Other" is always grey. */
export function seriesColor(index: number, isOther = false): string {
  if (isOther) return "var(--series-other)";
  return `var(--series-${(index % 4) + 1})`;
}
