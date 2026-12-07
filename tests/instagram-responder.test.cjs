"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function responder({ values = {}, respond, paused = false, generate } = {}) {
  const data = new Map(Object.entries({ llm_api_key: "configured-test-key", outstand_api_key: "delivery-test-key", ...values }));
  const calls = [], generated = [], sent = [];
  const q = {
    get: (_sql, key) => data.has(key) ? { value: data.get(key) } : undefined,
    run: (sql, key, value) => sql.startsWith("DELETE") ? data.delete(key) : data.set(key, value),
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/qwenwork.js"), "utf8"), {
    module: mod, __dirname: path.join(__dirname, "../server"), process: { env: {} },
    URL, URLSearchParams, AbortSignal, AbortController, Buffer, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      const r = respond ? respond(url, options) : { status: 200, body: { message: { id: "reply-1" } } };
      return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body };
    },
    require: name => name === "./db" ? { q }
      : name === "./config" ? { get: key => data.get(key) || "" }
      : name === "./meta" ? { direct: () => false }
      : name === "./inbox" ? { isPaused: () => paused, flagHuman() {}, recordOut: (...args) => sent.push(args) }
      : name === "./llm" ? { chat: async (...args) => { generated.push(args); return generate ? generate(...args) : { content: "Hello! How can I help?" }; } }
      : name === "node:fs" ? { readFileSync: () => JSON.stringify({ poll_token: "test-poll-token" }) }
      : require(name),
  });
  return { qw: mod.exports, data, calls, generated, sent };
}

const incoming = { source: "outstand", conversation_id: "test-conversation", mid: "customer-1", text: "Hello" };

test("an expired QwenWork login can reply through the configured app provider, once", async () => {
  const f = responder({ values: { qw_client_id: "test-client", qw_access_token: "expired", qw_expires_at: "1" } });
  await f.qw.onIncoming(incoming);
  await f.qw.onIncoming(incoming);
  assert.equal(f.generated.length, 1);
  assert.equal(f.generated[0][1].json, false);
  assert.equal(f.generated[0][0][1].content, "Hello");
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /^https:\/\/api\.outstand\.so\/v1\/conversations\/test-conversation\/messages$/);
  assert.equal(JSON.parse(f.calls[0].options.body).content, "Hello! How can I help?");
  assert.equal(f.sent.length, 1);
  assert.equal(f.data.get("dm_last_provider"), "configured_ai");
  assert.equal(f.data.has("qw_last_error"), false);
});

test("a failed QwenWork turn falls back and delivers instead of silently dropping the DM", async () => {
  const f = responder({
    values: { qw_client_id: "test-client", qw_access_token: "valid", qw_expires_at: String(Date.now() + 3600000), qw_mode: "none" },
    respond: url => url.endsWith("/sessions")
      ? { status: 202, body: { session_id: "session-1", first_turn_id: "turn-1" } }
      : url.includes("/turns/")
        ? { status: 200, body: { status: "failed", error: { code: "billing_error" } } }
        : { status: 200, body: { message: { id: "reply-1" } } },
  });
  await f.qw.onIncoming(incoming);
  assert.equal(f.generated.length, 1);
  assert.equal(f.sent.length, 1);
  assert.ok(JSON.parse(f.data.get("qw_done")).includes(incoming.mid));
});

test("a healthy QwenWork answer keeps using QwenWork", async () => {
  const f = responder({
    values: { qw_client_id: "test-client", qw_access_token: "valid", qw_expires_at: String(Date.now() + 3600000), qw_mode: "none" },
    respond: url => url.endsWith("/sessions")
      ? { status: 202, body: { session_id: "session-1", first_turn_id: "turn-1" } }
      : { status: 200, body: { status: "completed", final_message: "QwenWork reply" } },
  });
  assert.equal(await f.qw.answer("test-conversation", "Hello"), "QwenWork reply");
  assert.equal(f.generated.length, 0);
  assert.equal(f.data.get("dm_last_provider"), "qwenwork");
});

test("founder takeover still prevents all automatic replies", async () => {
  const f = responder({ paused: true });
  await f.qw.onIncoming(incoming);
  assert.equal(f.generated.length, 0);
  assert.equal(f.calls.length, 0);
});

function poller({ messages, firstRun = false }) {
  const data = new Map(firstRun ? [] : [["ig_poll_since", String(Date.now() - 60000)]]);
  const received = [];
  const q = {
    get: (_sql, key) => data.has(key) ? { value: data.get(key) } : undefined,
    run: (sql, key, value) => {
      if (sql.startsWith("INSERT INTO config")) data.set(key, value);
      return { changes: 0 }; // every message was already imported before the failed reply
    },
  };
  const qw = { dmEnabled: () => true, outstandKey: () => "test-key", outstandBase: () => "https://delivery.example", onIncoming: async item => received.push(item) };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/inbox.js"), "utf8"), {
    module: mod, __dirname: path.join(__dirname, "../server"), process: { env: {} },
    Date, AbortSignal, setInterval,
    fetch: async url => ({ ok: true, json: async () => url.includes("/messages?") ? { data: messages } : { data: [{ id: "test-conversation" }] } }),
    require: name => name === "./db" ? { q } : name === "./qwenwork" ? qw : require(name),
  });
  return { inbox: mod.exports, received };
}

test("polling retries the newest already-imported unanswered message after an AI failure", async () => {
  const f = poller({ messages: [
    { id: "latest", direction: "inbound", content: "Hello again", createdAt: new Date(Date.now() - 120000).toISOString() },
    { id: "older", direction: "inbound", content: "Hello", createdAt: new Date(Date.now() - 180000).toISOString() },
  ] });
  await f.inbox.pollOutstand();
  assert.equal(f.received.length, 1);
  assert.equal(f.received[0].mid, "latest");
});

test("polling does not retry a conversation that already has a newer outbound reply", async () => {
  const f = poller({ messages: [
    { id: "reply", direction: "outbound", content: "Hi", createdAt: new Date().toISOString() },
    { id: "customer", direction: "inbound", content: "Hello", createdAt: new Date(Date.now() - 120000).toISOString() },
  ] });
  await f.inbox.pollOutstand();
  assert.equal(f.received.length, 0);
});

test("polling leaves expired reply windows and first-run history unanswered", async () => {
  const old = { id: "old", direction: "inbound", content: "Hello", createdAt: new Date(Date.now() - 25 * 3600000).toISOString() };
  const expired = poller({ messages: [old] });
  await expired.inbox.pollOutstand();
  assert.equal(expired.received.length, 0);
  const fresh = poller({ messages: [{ ...old, createdAt: new Date().toISOString() }], firstRun: true });
  await fresh.inbox.pollOutstand();
  assert.equal(fresh.received.length, 0);
});
