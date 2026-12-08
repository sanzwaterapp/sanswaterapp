import assert from "node:assert/strict";
import { test } from "node:test";
import { createResourceCache } from "../src/resource-cache.js";

test("resource cache keeps recently used entries within its byte and entry limits", () => {
  const cache = createResourceCache({ maxBytes: 12, maxEntries: 2 });
  cache.put("a", "store:1", "a");
  cache.put("b", "store:1", "b");
  assert.equal(cache.get("a", "store:1").fresh, true);
  cache.put("c", "store:1", "c");
  assert.equal(cache.get("b", "store:1"), null);
  cache.put("d", "store:1", "1234567");
  assert.equal(cache.get("a", "store:1"), null);
  assert.equal(cache.get("d", "store:1").value, "1234567");
  cache.put("too-big", "store:1", "1234567890");
  assert.equal(cache.get("too-big", "store:1"), null);
});

test("cache entries are fresh only for their own version and time window", () => {
  let now = 0;
  const cache = createResourceCache({ maxAgeMs: 100, now: () => now });
  cache.put("page", "old:1", { rows: [1] });
  assert.deepEqual(cache.get("page", "old:1"), { value: { rows: [1] }, fresh: true });
  assert.equal(cache.get("page", "new:1").fresh, false);
  now = 100;
  assert.equal(cache.get("page", "old:1").fresh, false);
  cache.clear();
  assert.equal(cache.get("page", "old:1"), null);
});
