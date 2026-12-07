// node --test test/
// The bottom price strip scrolls two identical runs one after the other. A run has to be at least as wide as the
// strip, or an empty stretch shows at the right end once the first run has moved left. tickerReps says how many
// times the market list repeats inside a run to guarantee that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tickerReps } from '../src/lib/ticker.js';

test('tickerReps: a run is never narrower than the strip', () => {
  for (const [unit, view] of [[900, 1770], [900, 900], [900, 901], [300, 2560], [1200, 400], [37, 1829]]) {
    assert.ok(tickerReps(unit, view) * unit >= view, `${unit} x ${tickerReps(unit, view)} covers ${view}`);
  }
});

test('tickerReps: no more copies than needed', () => {
  assert.equal(tickerReps(900, 900), 1);
  assert.equal(tickerReps(900, 901), 2);
  assert.equal(tickerReps(900, 1770), 2);
  assert.equal(tickerReps(1200, 400), 1);
});

test('tickerReps: nothing measured yet means one copy', () => {
  for (const [unit, view] of [[0, 1000], [900, 0], [NaN, 1000], [900, undefined], [-5, 100]]) assert.equal(tickerReps(unit, view), 1);
});
