const encoder = new TextEncoder();

export function createResourceCache({
  maxBytes = 3 * 1024 * 1024,
  maxEntries = 48,
  maxAgeMs = 120_000,
  now = Date.now,
} = {}) {
  const entries = new Map();
  let bytes = 0;

  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.bytes;
  }

  return {
    get(key, version) {
      const entry = entries.get(key);
      if (!entry) return null;
      entries.delete(key);
      entries.set(key, entry);
      return {
        value: entry.value,
        fresh:
          !!version && entry.version === version && now() - entry.at < maxAgeMs,
      };
    },
    put(key, version, value) {
      remove(key);
      const size = encoder.encode(key + JSON.stringify(value)).length;
      if (size > maxBytes) return;
      entries.set(key, { value, version, at: now(), bytes: size });
      bytes += size;
      while (bytes > maxBytes || entries.size > maxEntries)
        remove(entries.keys().next().value);
    },
    remove,
    clear() {
      entries.clear();
      bytes = 0;
    },
  };
}
