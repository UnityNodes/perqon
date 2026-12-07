import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedGet, phoenixHealth } from './phoenix.ts';

const fakeRes = (status: number, body: string) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => body,
  headers: { get: (k: string) => (k === 'retry-after' ? '0' : null) },
});

// S2: during a Phoenix outage the last good body must be served back FLAGGED stale, so callers that
// need freshness (the realized-vol refresh) can refuse to advance their freshness clock instead of
// treating stale candles as fresh. This pins the signal candles()/refreshVol() rely on.
test('cachedGet serves the last good body as stale when Phoenix errors', async () => {
  const path = `/__test_stale__/${Date.now()}`; // unique so the module cache starts empty for it
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async () => fakeRes(200, '{"ok":1}')) as any;
    const a = await cachedGet(path, 0); // ttl 0 forces a real fetch each call
    assert.equal(a.status, 200);
    assert.equal(a.text, '{"ok":1}');
    assert.notEqual(a.stale, true, 'a fresh 200 is not stale');

    globalThis.fetch = (async () => fakeRes(429, 'rate limited')) as any;
    const b = await cachedGet(path, 0);
    assert.equal(b.status, 200, 'serves the last good status, not the 429');
    assert.equal(b.text, '{"ok":1}', 'serves the last good body');
    assert.equal(b.stale, true, 'flags it stale so freshness-sensitive callers can tell');
  } finally {
    globalThis.fetch = orig;
    phoenixHealth.rateLimitedUntil = 0; // do not leak a rate-limit window into other tests
  }
});
