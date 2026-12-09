"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const SERVER = path.join(__dirname, "../server");

function fixture(t, { queue = [], replyFails = false } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  // Use the production inbox tables, with an isolated database and no accounts.
  const schema = fs.readFileSync(path.join(SERVER, "db.js"), "utf8")
    .match(/CREATE TABLE IF NOT EXISTS social_conversations[\s\S]*?CREATE INDEX IF NOT EXISTS idx_social_msg_conv[^\n]+/)[0];
  db.exec(schema);
  const f = { failSave: false, replies: [], queueWrites: [] };
  const q = {
    all: (sql, ...args) => db.prepare(sql).all(...args),
    get: (sql, ...args) => db.prepare(sql).get(...args),
    run: (sql, ...args) => {
      if (f.failSave && sql.includes("INSERT OR IGNORE INTO social_messages")) throw Error("storage unavailable");
      return db.prepare(sql).run(...args);
    },
  };
  const qw = {
    dmEnabled: () => false,
    onIncoming: async item => {
      f.replies.push(item);
      if (replyFails) throw Error("AI unavailable");
    },
  };
  function load(name, deps) {
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(SERVER, name), "utf8"), {
      module: mod, __dirname: SERVER, Buffer, Date, setInterval,
      console: { error() {} },
      process: { env: { IG_APP_SECRET: "test-secret" } },
      require: name => Object.hasOwn(deps, name) ? deps[name] : require(name),
    });
    return mod.exports;
  }
  f.inbox = load("inbox.js", { "./db": { q }, "./qwenwork": qw });
  f.webhook = load("igwebhook.js", {
    "./db": { q, DATA_DIR: "/test-only" }, "./meta": { direct: () => true },
    "./inbox": f.inbox, "./qwenwork": qw,
    "node:fs": {
      readFileSync: file => {
        if (file.endsWith("ig-webhook-queue.json")) return JSON.stringify({ seq: queue.length, queue });
        if (file.endsWith("igwebhook-config.json")) return "{}";
        throw Error("no file");
      },
      writeFileSync: (_file, body) => f.queueWrites.push(JSON.parse(body)),
    },
  });
  f.deliver = async ({ mid = "message-1", signed = true } = {}) => {
    const raw = Buffer.from(JSON.stringify({ entry: [{ messaging: [{
      sender: { id: "123456" }, recipient: { id: "account-1" }, timestamp: 1796788800000,
      message: { mid, text: "A new Meta conversation" },
    }] }] }));
    const signature = "sha256=" + crypto.createHmac("sha256", "test-secret").update(raw).digest("hex");
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    await f.webhook.handle({ method: "POST", headers: signed ? { "x-hub-signature-256": signature } : {} },
      res, new URL("https://test.example/api/ig-webhook"), raw);
    return res;
  };
  return f;
}

test("signed Meta messages appear in the dashboard's SQLite inbox without AI being enabled", async t => {
  const f = fixture(t);
  assert.equal((await f.deliver()).status, 200);
  const conversations = f.inbox.list();
  assert.equal(conversations.length, 1);
  assert.equal(conversations[0].id, "123456");
  assert.equal(conversations[0].unread, 1);
  assert.equal(conversations[0].last_text, "A new Meta conversation");
  const messages = f.inbox.thread("123456").messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].external_mid, "message-1");
  assert.equal(messages[0].direction, "in");
});

test("Meta retries do not duplicate inbox messages, unread counts, or AI replies", async t => {
  const f = fixture(t);
  await f.deliver();
  await f.deliver();
  assert.equal(f.inbox.list()[0].unread, 1);
  assert.equal(f.inbox.thread("123456").messages.length, 1);
  assert.equal(f.replies.length, 1);
});

test("a storage failure asks Meta to retry and the retry saves the message", async t => {
  const f = fixture(t);
  f.failSave = true;
  assert.equal((await f.deliver()).status, 503);
  assert.equal(f.queueWrites.length, 0);
  assert.equal(f.replies.length, 0);
  f.failSave = false;
  assert.equal((await f.deliver()).status, 200);
  assert.equal(f.inbox.list()[0].unread, 1);
  assert.equal(f.inbox.thread("123456").messages.length, 1);
});

test("an AI failure cannot prevent the incoming message from appearing in the inbox", async t => {
  const f = fixture(t, { replyFails: true });
  assert.equal((await f.deliver()).status, 200);
  assert.equal(f.inbox.thread("123456").messages.length, 1);
});

test("unsigned Meta requests cannot write into the inbox", async t => {
  const f = fixture(t);
  assert.equal((await f.deliver({ signed: false })).status, 403);
  assert.equal(f.inbox.list().length, 0);
  assert.equal(f.queueWrites.length, 0);
});

test("startup restores retained Meta messages once without sending replies or importing Outstand", t => {
  const f = fixture(t, { queue: [
    { seq: 1, mid: "meta-1", source: "meta", sender_id: "123456", text: "Retained DM", ts: 1796788800000 },
    { seq: 2, mid: "legacy-1", sender_id: "123456", recipient_id: "account-1", text: "Earlier Meta DM", ts: 1796788800001 },
    { seq: 3, mid: "outstand-1", source: "outstand", sender_id: "other", conversation_id: "old", text: "Old provider" },
  ] });
  assert.equal(f.webhook.restoreMetaInbox(), 2);
  assert.equal(f.webhook.restoreMetaInbox(), 0);
  assert.equal(f.inbox.list().length, 1);
  assert.equal(f.inbox.list()[0].unread, 2);
  assert.equal(f.inbox.thread("123456").messages.length, 2);
  assert.equal(f.replies.length, 0);
});

test("a queued delivery whose earlier database save failed is saved on Meta's retry", async t => {
  const f = fixture(t, { queue: [{
    seq: 1, mid: "message-1", source: "meta", sender_id: "123456", conversation_id: "123456", text: "Queued only",
  }] });
  assert.equal((await f.deliver()).status, 200);
  assert.equal(f.inbox.thread("123456").messages.length, 1);
  assert.equal(f.replies.length, 1);
});
