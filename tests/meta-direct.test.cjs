"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

function fixture() {
  const values = new Map();
  const calls = [];
  const q = {
    get: (_sql, key) => values.has(key) ? { value: values.get(key) } : undefined,
    run: (_sql, key, value) => { values.set(key, value); return { changes: 1 }; },
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/meta.js"), "utf8"), {
    module: mod, URL, URLSearchParams, AbortSignal, setInterval, Date,
    process: { env: { IG_PROVIDER: "meta", IG_ACCOUNT_ID: "account-1", IG_APP_ID: "app-1", IG_APP_SECRET: "app-secret", IG_ACCESS_TOKEN: "bootstrap-token" } },
    require: name => name === "./db" ? { q } : name === "./config" ? {} : require(name),
    fetch: async (url, options = {}) => {
      calls.push({ url: String(url), options });
      return { ok: true, status: 200, json: async () => String(url).includes("oauth/access_token")
        ? { access_token: "renewed-token", expires_in: 5184000 }
        : { message_id: "message-1" } };
    },
  });
  return { meta: mod.exports, calls, values };
}

test("Render renews its own Meta system-user token and sends replies directly", async () => {
  const f = fixture();
  assert.equal((await f.meta.renew()).ok, true);
  assert.equal(f.values.get("ig_meta_access_token"), "renewed-token");
  const sent = await f.meta.send("customer-1", "Hello");
  assert.equal(sent.ok, true);
  assert.equal(sent.id, "message-1");
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1].url, /^https:\/\/graph\.facebook\.com\/v27\.0\/account-1\/messages$/);
  assert.equal(f.calls[1].options.headers.Authorization, "Bearer renewed-token");
  assert.equal(JSON.parse(f.calls[1].options.body).recipient.id, "customer-1");
  assert.equal(JSON.parse(f.calls[1].options.body).message.text, "Hello");
});

test("a signed Meta DM reaches the inbox and AI once; an unsigned DM is rejected", async () => {
  const received = [], answered = [];
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/igwebhook.js"), "utf8"), {
    module: mod, __dirname: path.join(__dirname, "../server"), Buffer, Date,
    process: { env: { IG_APP_SECRET: "test-secret", IG_VERIFY_TOKEN: "test-verify" } },
    require: name => name === "./db" ? { DATA_DIR: "/unused", q: { get: () => undefined } }
      : name === "./meta" ? { direct: () => true }
      : name === "./inbox" ? { recordIn: item => { received.push(item); return true; } }
      : name === "./qwenwork" ? { onIncoming: async item => { answered.push(item); } }
      : name === "node:fs" ? { readFileSync: () => { throw Error("no config"); }, writeFileSync: () => {} }
      : require(name),
  });
  const raw = Buffer.from(JSON.stringify({ entry: [{ messaging: [{
    sender: { id: "customer-1" }, recipient: { id: "account-1" }, timestamp: Date.now(),
    message: { mid: "mid-1", text: "Hello" },
  }] }] }));
  const signature = "sha256=" + crypto.createHmac("sha256", "test-secret").update(raw).digest("hex");
  const response = () => { const r = { status: 0, body: "", writeHead(code) { this.status = code; }, end(body) { this.body = body; } }; return r; };
  const url = new URL("https://earnest.example/api/ig-webhook");
  const denied = response();
  await mod.exports.handle({ method: "POST", headers: {} }, denied, url, raw);
  assert.equal(denied.status, 403);
  const accepted = response();
  await mod.exports.handle({ method: "POST", headers: { "x-hub-signature-256": signature } }, accepted, url, raw);
  assert.equal(accepted.status, 200);
  assert.equal(received.length, 1);
  assert.equal(answered.length, 1);
  assert.equal(answered[0].conversation_id, "customer-1");
  assert.equal(answered[0].source, "meta");
});

test("Render retries a recent Meta DM after an AI or send failure", async () => {
  const messages = [];
  const q = {
    get: (_sql, key) => key === "ig_meta_started_at" ? { value: new Date(Date.now() - 3600000).toISOString() } : undefined,
    all: () => [{ conversation_id: "123456", external_mid: "mid-1", text: "Help", created_at: new Date(Date.now() - 60000).toISOString() }],
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/inbox.js"), "utf8"), {
    module: mod, __dirname: path.join(__dirname, "../server"), Date, setInterval,
    require: name => name === "./db" ? { q }
      : name === "./meta" ? { direct: () => true }
      : name === "./qwenwork" ? { dmEnabled: () => true, onIncoming: async item => messages.push(item) }
      : require(name),
  });
  await mod.exports.retryMeta();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sender_id, "123456");
  assert.equal(messages[0].mid, "mid-1");
});
