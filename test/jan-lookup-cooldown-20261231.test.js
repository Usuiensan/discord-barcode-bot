import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifySourceError,
  fetchAskulJan,
  noteRetailSourceError,
  resetRetailCooldownForTests,
  retailCooldownRemainingMs
} from '../src/janLookup.js';

test('source errors are classified for the log', () => {
  assert.equal(classifySourceError(new Error('HTTP 403 for www.askul.co.jp')), 'http-403');
  assert.equal(classifySourceError(new Error('HTTP 429 for www.askul.co.jp')), 'http-429');
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  assert.equal(classifySourceError(timeout), 'timeout');
  assert.equal(classifySourceError(new Error('アスクル cooldown (12 min left)')), 'cooldown');
  assert.equal(classifySourceError(new Error('boom')), 'error');
});

test('403 starts a cooldown and the next lookup does not fetch', async () => {
  resetRetailCooldownForTests();
  let calls = 0;
  const blocked = async () => {
    calls += 1;
    throw new Error('HTTP 403 for www.askul.co.jp');
  };
  await assert.rejects(fetchAskulJan('4582465653138', blocked), /HTTP 403/);
  assert.equal(calls, 1);
  assert.ok(retailCooldownRemainingMs('アスクル') > 0);
  // Second lookup fails fast without touching the site.
  await assert.rejects(fetchAskulJan('4582465653138', blocked), /cooldown/);
  assert.equal(calls, 1);
  resetRetailCooldownForTests();
});

test('timeout does not start a cooldown', () => {
  resetRetailCooldownForTests();
  const timeout = new Error('aborted');
  timeout.name = 'TimeoutError';
  assert.equal(noteRetailSourceError('アスクル', timeout), 'timeout');
  assert.equal(retailCooldownRemainingMs('アスクル'), 0);
});
