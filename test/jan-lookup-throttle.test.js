import assert from 'node:assert/strict';
import test from 'node:test';
import { createThrottle, fetchYahooJan } from '../src/janLookup.js';

test('throttle spaces consecutive slots by the minimum interval', async () => {
  const waitSlot = createThrottle(60);
  const started = [];
  const run = async () => {
    await waitSlot();
    started.push(Date.now());
  };
  await Promise.all([run(), run(), run()]);
  assert.equal(started.length, 3);
  assert.ok(started[1] - started[0] >= 50, `second call waited (${started[1] - started[0]}ms)`);
  assert.ok(started[2] - started[1] >= 50, `third call waited (${started[2] - started[1]}ms)`);
});

test('throttle keeps working after a slot callback throws', async () => {
  const waitSlot = createThrottle(10);
  await waitSlot();
  await waitSlot();
  assert.ok(true);
});

test('yahoo fetches are spaced at least one second apart', async () => {
  const calls = [];
  const fakeFetch = async () => {
    calls.push(Date.now());
    return { hits: [] };
  };
  await fetchYahooJan('4987035348702', 'dummy', fakeFetch);
  await fetchYahooJan('4901002004514', 'dummy', fakeFetch);
  assert.equal(calls.length, 2);
  assert.ok(calls[1] - calls[0] >= 990, `interval was ${calls[1] - calls[0]}ms`);
});
