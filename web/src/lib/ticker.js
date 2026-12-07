// Pure helper for the bottom price strip (shell.js renderTicker). Plain ES module with no browser APIs.

/**
 * The strip scrolls two identical runs one after the other, each moving left by its own width. While a run is
 * narrower than the strip an empty stretch shows at the right end, so each run repeats the market list until it is
 * at least as wide as the strip. `unitWidth` is the width of one copy of the list (gaps included), `viewWidth` the
 * width of the strip. Unmeasured input (0, NaN, undefined) gives one copy.
 */
export function tickerReps(unitWidth, viewWidth) {
  if (!(unitWidth > 0) || !(viewWidth > 0)) return 1;
  return Math.max(1, Math.ceil(viewWidth / unitWidth));
}
