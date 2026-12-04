"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function fixture({ failure = false } = {}) {
  const calls = [];
  let listener = null;
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/persist.js"), "utf8"), {
    module: mod,
    process: { env: { SUPABASE_URL: "https://storage.example", SUPABASE_ANON_KEY: "test-storage-key" }, on() {} },
    console: { log() {}, error() {} }, AbortSignal, setImmediate,
    setTimeout: () => 1, clearTimeout() {},
    require: () => ({ db: { prepare: () => ({ run() {} }) }, q: { all: () => [{ key: "test", value: "value" }] }, onChange: fn => { listener = fn; } }),
    fetch: async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET" });
      return { ok: !failure, status: failure ? 502 : 200, json: async () => [] };
    },
  });
  return { persist: mod.exports, calls, changed: sql => listener && listener(sql) };
}

test("a failed startup database read cannot overwrite durable data with seed rows", async () => {
  const f = fixture({ failure: true });
  const result = await f.persist.init();
  assert.equal(result.error, "HTTP 502");
  f.changed("INSERT INTO config VALUES ('seed','value')");
  f.persist.markDirty("UPDATE config SET value='seed'");
  await f.persist.flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "GET");
});

test("successful hydration still enables the normal durable write path", async () => {
  const f = fixture();
  await f.persist.init();
  f.changed("UPDATE config SET value='updated'");
  await f.persist.flush();
  assert.equal(f.calls.filter(c => c.method === "POST").length, 2);
});
