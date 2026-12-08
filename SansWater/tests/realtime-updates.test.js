import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { createApp } from "../server/app.js";
import { createRealtimeSession } from "../server/realtime-session.js";
import { connectLiveUpdates } from "../src/live-updates.js";

test("a valid depot session receives a signed, read-only Realtime credential", async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid: "realtime-test" };
  const app = createApp({
    dbPath: ":memory:",
    auth: { provider: "local" },
    photoStorage: { driver: "local", cache: false },
    liveEvents: false,
    realtimeSession: createRealtimeSession({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: "sb_publishable_test",
      DEPOT_REALTIME_SIGNING_JWK: JSON.stringify(jwk),
    }),
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const api = `http://127.0.0.1:${app.server.address().port}/api`;

  assert.equal((await fetch(`${api}/events`)).status, 404);
  assert.equal((await fetch(`${api}/realtime-session`)).status, 401);
  const setup = await fetch(`${api}/setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Owner QA",
      username: "owner",
      password: "Realtime-QA-only",
      depotName: "Depot QA",
    }),
  });
  assert.equal(setup.status, 200);
  const headers = { cookie: setup.headers.get("set-cookie").split(";")[0] };
  const state = await (await fetch(`${api}/state`, { headers })).json();
  assert.equal(state.realtimeEnabled, true);
  const compact = await (await fetch(`${api}/state?view=home`, { headers })).json();
  assert.equal(compact.stateView, "home");
  assert.deepEqual(compact.user, state.user);
  assert.deepEqual(compact.products, state.products);
  for (const key of ["customers", "orders", "trips", "debts", "staff"]) {
    assert.ok(Array.isArray(state[key]));
    assert.equal(Object.hasOwn(compact, key), false);
    assert.equal(Object.hasOwn(compact.partVersions, key), false);
  }
  const known = new URLSearchParams({ view: "home", known: JSON.stringify(compact.partVersions) });
  const unchanged = await (await fetch(`${api}/state?${known}`, { headers })).json();
  assert.equal(unchanged.stateView, "home");
  assert.equal(unchanged.partial, true);
  assert.equal(Object.hasOwn(unchanged, "products"), false);
  const response = await fetch(`${api}/realtime-session`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const session = await response.json();
  const [header, payload, signature] = session.token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.role, "depot_realtime_listener");
  assert.equal(claims.sub, state.user.id);
  assert.equal(claims.depot_realtime, session.topic);
  assert.equal(claims.exp - claims.iat, 300);
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      {
        key: publicKey,
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(signature, "base64url"),
    ),
    true,
  );

  await fetch(`${api}/logout`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(
    (await fetch(`${api}/realtime-session`, { headers })).status,
    401,
  );
});

test("returning at WIB rollover refreshes daily data even at the same revision", async () => {
  const documentImpl = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const state = { today: "2026-12-08", syncVersion: "store:1" };
  const updates = [];
  const timers = [];
  const stop = connectLiveUpdates({
    documentImpl,
    windowImpl: new EventTarget(),
    getState: () => state,
    refresh: (...args) => updates.push(args),
    request: async () => ({ day: "2026-12-09", version: "store:1" }),
    setTimer: (fn, delay) => { if (delay === 150) timers.push(fn); },
    clearTimer() {},
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(timers.length, 1);
    timers[0]();
    assert.deepEqual(updates, [["store:1", "2026-12-09"]]);
  } finally {
    stop();
  }
});

test("missed revisions catch up at join and after disconnect, and hidden tabs stop", async () => {
  const state = {
    realtimeEnabled: true,
    syncVersion: "depot:1",
    today: "2026-11-20",
  };
  const documentImpl = Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  const windowImpl = new EventTarget();
  const calls = [];
  const timers = new Map();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let finishFirstProbe,
    transport,
    remote = "depot:2",
    closed = 0;
  const stop = connectLiveUpdates({
    documentImpl,
    windowImpl,
    getState: () => state,
    refresh: (version) => {
      state.syncVersion = version;
    },
    request: async (path) => {
      calls.push(path);
      if (path === "/realtime-session") return { validFor: 300 };
      if (!finishFirstProbe)
        return new Promise((resolve) => {
          finishFirstProbe = resolve;
        });
      return { version: remote, day: state.today };
    },
    subscribe: async (_, change, status) => {
      transport = { change, status };
      return () => {
        closed++;
      };
    },
    setTimer: (callback, ms) => {
      const id = Symbol();
      timers.set(id, { callback, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  function refreshPending() {
    const [id, { callback }] = [...timers].find(([, task]) => task.ms === 150);
    timers.delete(id);
    callback();
  }
  try {
    await flush();
    transport.status("SUBSCRIBED");
    finishFirstProbe({ version: "depot:1", day: state.today });
    await flush();
    refreshPending();
    assert.equal(state.syncVersion, "depot:2");

    transport.change({ version: "depot:3" });
    refreshPending();
    assert.equal(state.syncVersion, "depot:3");

    remote = "depot:4";
    transport.status("CHANNEL_ERROR");
    await flush();
    refreshPending();
    assert.equal(state.syncVersion, "depot:4");
    assert.equal(closed, 1);

    documentImpl.visibilityState = "hidden";
    documentImpl.dispatchEvent(new Event("visibilitychange"));
    transport.change({ version: "depot:5" });
    assert.equal(timers.size, 0);
    assert.deepEqual(calls, [
      "/sync-version",
      "/realtime-session",
      "/sync-version",
      "/sync-version",
    ]);
  } finally {
    stop();
  }
});
