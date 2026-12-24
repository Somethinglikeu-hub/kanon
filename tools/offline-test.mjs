import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const scope = 'https://example.org/project/';
const events = {};
const removed = [];
const cache = { match: async path => path === './index.html' ? 'shell' : undefined };
runInNewContext(readFileSync('sw.js', 'utf8'), {
  self: {
    registration: { scope }, clients: { claim() {} },
    addEventListener(name, handler) { events[name] = handler; }
  },
  URL,
  caches: {
    keys: async () => ['kanon-shell-v3', 'sibling-v3'],
    delete: name => removed.push(name),
    open: async () => cache
  },
  fetch: async () => { throw new Error('offline'); }
});
await new Promise(waitUntil => events.activate({ waitUntil }));
assert.deepEqual(removed, ['kanon-shell-v3']);
let intercepted = false;
const respondWith = () => { intercepted = true; };
events.fetch({ request: { method: 'POST', url: scope }, respondWith });
events.fetch({ request: { method: 'GET', url: 'https://example.org/other/' }, respondWith });
assert.equal(intercepted, false);
events.fetch({ request: { method: 'GET', url: scope + 'api/data' }, respondWith });
assert.equal(intercepted, false);
cache.match = async key => key === scope + 'app.js' ? 'script' : undefined;
const result = await new Promise(respondWith => events.fetch({
  request: { method: 'GET', url: scope + 'app.js?v=2' }, respondWith
}));
assert.equal(result, 'script');
