import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../workers/comment-notifier/worker.js';

test('unconfigured notification secrets fail closed before contacting email services', async () => {
  const originalFetch = globalThis.fetch;
  let outboundRequests = 0;
  globalThis.fetch = async () => {
    outboundRequests++;
    throw new Error('Tests must never contact email services');
  };
  try {
    for (const env of [{}, { NOTIFY_SECRET: '' }, { NOTIFY_SECRET: 'expected' }]) {
      const response = await worker.fetch(new Request('https://notify.example/', {
        method: 'POST',
        body: JSON.stringify({ type: 'new_comment', comment: {}, postTitle: 'Test', postUrl: 'https://example.com/' }),
      }), env, {});
      assert.equal(response.status, 401);
    }
    assert.equal(outboundRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
