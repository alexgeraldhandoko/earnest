"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function fixture({ values = {}, respond, direct = false, env = {} } = {}) {
  const data = new Map(Object.entries({ qw_client_id: "Alexander-Gerald", ...values }));
  const calls = [];
  const q = {
    get: (_sql, key) => data.has(key) ? { value: data.get(key) } : undefined,
    run: (sql, key, value) => sql.startsWith("DELETE") ? data.delete(key) : data.set(key, value),
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../server/qwenwork.js"), "utf8"), {
    module: mod, __dirname: path.join(__dirname, "../server"), process: { env },
    URL, URLSearchParams, AbortSignal, AbortController, Buffer, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      const r = respond(url, options);
      return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body };
    },
    require: name => name === "./db" ? { q }
      : name === "./config" ? {}
      : name === "./meta" ? { direct: () => direct }
      : name === "node:fs" ? { readFileSync: () => JSON.stringify({ poll_token: "test-handoff-secret" }) }
      : require(name),
  });
  return { qw: mod.exports, data, calls };
}

test("renewal borrows the callback owner's access token without taking its refresh token", async () => {
  const f = fixture({
    values: { qw_token_source: "https://existing-earnest.example", qw_access_token: "expired", qw_expires_at: "1" },
    respond: () => ({ status: 200, body: { client_id: "Alexander-Gerald", access_token: "current", refresh_token: "stays-with-owner", expires_at: Date.now() + 3600000 } }),
  });
  assert.equal(await f.qw.getAccessToken(false), "current");
  assert.equal(f.data.get("qw_access_token"), "current");
  assert.equal(f.data.has("qw_refresh_token"), false);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /^https:\/\/existing-earnest.example\/api\/qwenwork-oauth\/export-tokens\?/);
  assert.equal(f.calls[0].options.method, undefined, "handoff is read-only");
});

test("a rejected OpenAPI token refreshes through the existing relay and retries once", async () => {
  const f = fixture({
    values: { qw_token_source: "https://existing-earnest.example", qw_access_token: "previous", qw_expires_at: String(Date.now() + 3600000) },
    respond: (url, options) => url.includes("/export-tokens")
      ? { status: 200, body: { client_id: "Alexander-Gerald", access_token: "renewed", expires_at: Date.now() + 3600000 } }
      : { status: options.headers.Authorization === "Bearer renewed" ? 200 : 401, body: { modes: [] } },
  });
  assert.equal((await f.qw.api("GET", "/session-modes")).status, 200);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].options.headers.Authorization, "Bearer previous");
  assert.match(f.calls[1].url, /\/export-tokens\?/);
  assert.equal(f.calls[2].options.headers.Authorization, "Bearer renewed");
});

test("handoff rejects another OAuth client's token without changing local authorization", async () => {
  const f = fixture({
    values: { qw_token_source: "https://existing-earnest.example" },
    respond: () => ({ status: 200, body: { client_id: "different-client", access_token: "wrong", expires_at: Date.now() + 3600000 } }),
  });
  assert.equal(await f.qw.getAccessToken(false), null);
  assert.equal(f.data.has("qw_access_token"), false);
});

test("OAuth preserves the permanent registered callback and creates PKCE S256 state", async () => {
  const f = fixture(); let status, headers;
  await f.qw.handle({ method: "GET" }, { writeHead: (code, h) => { status = code; headers = h; }, end() {} }, new URL("https://xuw6xcjq.qwenwork.page/api/qwenwork-oauth/start"));
  assert.equal(status, 302);
  const location = new URL(headers.Location);
  assert.equal(location.searchParams.get("redirect_uri"), "https://xuw6xcjq.qwenwork.page/api/qwenwork-oauth-callback");
  assert.equal(location.searchParams.get("client_id"), "Alexander-Gerald");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal(JSON.parse(f.data.get("qw_pkce")).state, location.searchParams.get("state"));
});

test("an unavailable handoff never reroutes a sibling or sends a synthetic message", async () => {
  const f = fixture({
    values: { qw_token_source: "https://existing-earnest.example" },
    respond: () => ({ status: 404, body: { error: "not found" } }),
  });
  assert.equal(await f.qw.getAccessToken(false), null);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /\/export-tokens\?/);
});

test("direct mode rejects the old page's token and uses only Render's own QwenWork login", async () => {
  const f = fixture({
    direct: true,
    env: { QW_CLIENT_ID: "render-client", QW_REDIRECT_URI: "https://earnest-g2kz.onrender.com/api/qwenwork-oauth-callback" },
    values: { qw_token_source: "https://old-page.example", qw_access_token: "borrowed", qw_refresh_token: "borrowed-refresh", qw_expires_at: "1" },
    respond: () => ({ status: 200, body: { access_token: "own-token", refresh_token: "own-refresh", expires_in: 3600 } }),
  });
  assert.equal(await f.qw.getAccessToken(false), null);
  assert.equal(f.qw.dmEnabled(), false);
  assert.equal(f.calls.length, 0);
  f.data.set("qw_direct_authorized", "1");
  assert.equal(await f.qw.getAccessToken(false), "own-token");
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /^https:\/\/qwenwork\.ai\/auth\/oauth\/token$/);
  assert.equal(f.calls[0].options.body.get("client_id"), "render-client");
  assert.equal(f.qw.dmEnabled(), true);
});

test("fragment login keeps the code out of the old page's HTTP callback", async () => {
  const f = fixture({ direct: true, env: { QW_CLIENT_ID: "Alexander-Gerald" } });
  let status, headers;
  await f.qw.handle({ method: "GET" }, { writeHead: (code, h) => { status = code; headers = h; }, end() {} }, new URL("https://earnest-g2kz.onrender.com/api/qwenwork-oauth/fragment-start"));
  assert.equal(status, 302);
  const location = new URL(headers.Location);
  assert.equal(location.searchParams.get("response_mode"), "fragment");
  assert.equal(location.searchParams.get("redirect_uri"), "https://xuw6xcjq.qwenwork.page/api/qwenwork-oauth-callback");
  assert.equal(location.searchParams.get("client_id"), "Alexander-Gerald");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal(JSON.parse(f.data.get("qw_fragment_pkce")).state, location.searchParams.get("state"));
});

test("Render exchanges a pasted fragment and stores its own renewable token", async () => {
  const f = fixture({
    direct: true, env: { QW_CLIENT_ID: "Alexander-Gerald" },
    values: { qw_token_source: "https://old-page.example", qw_warm: '{"session_id":"old"}', qw_convs: '{"one":{"session_id":"old"}}' },
    respond: (url) => url.endsWith("/auth/oauth/token")
      ? { status: 200, body: { access_token: "own-access", refresh_token: "own-refresh", expires_in: 3600 } }
      : { status: 401, body: {} },
  });
  let location;
  await f.qw.handle({ method: "GET" }, { writeHead: (_code, h) => { location = new URL(h.Location); }, end() {} }, new URL("https://earnest-g2kz.onrender.com/api/qwenwork-oauth/fragment-start"));
  const state = location.searchParams.get("state");
  const callback = `https://xuw6xcjq.qwenwork.page/api/qwenwork-oauth-callback#code=one-time-code&state=${state}`;
  const body = Buffer.from(new URLSearchParams({ callback_url: callback }).toString());
  let status, page;
  await f.qw.handle({ method: "POST" }, { writeHead: (code) => { status = code; }, end: (text) => { page = text; } }, new URL("https://earnest-g2kz.onrender.com/api/qwenwork-oauth/fragment-finish"), body);
  assert.equal(status, 200);
  assert.match(page, /QwenWork connected to Render/);
  assert.equal(f.calls[0].url, "https://qwenwork.ai/auth/oauth/token");
  assert.equal(f.calls[0].options.body.get("redirect_uri"), "https://xuw6xcjq.qwenwork.page/api/qwenwork-oauth-callback");
  assert.equal(f.calls[0].options.body.get("code"), "one-time-code");
  assert.equal(f.calls.length, 1, "connecting must not create a billable AI session");
  assert.equal(f.data.get("qw_access_token"), "own-access");
  assert.equal(f.data.get("qw_refresh_token"), "own-refresh");
  assert.equal(f.data.get("qw_direct_authorized"), "1");
  assert.equal(f.data.has("qw_token_source"), false);
  assert.equal(f.data.has("qw_warm"), false);
  assert.equal(f.data.has("qw_convs"), false);
});
