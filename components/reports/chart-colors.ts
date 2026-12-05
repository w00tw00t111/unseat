// Chart colours for the Reports page, as CSS variables on the page wrapper.
//
// Two series at most (created vs resolved), so two hues: blue and orange,
// stepped separately for light and dark and checked for colour-blind
// separation against each card surface. Orange is under 3:1 on the light
// card, so every chart also has direct labels and a table view.
export const CHART_COLORS =
  "[--series-1:#257de0] [--series-2:#f47230] dark:[--series-1:#338ced] dark:[--series-2:#e76624]";
