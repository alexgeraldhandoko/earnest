/* Direct Instagram messaging through Meta's Facebook Graph API.
   The existing Earnest credential is a Unified Login system-user token. */
"use strict";
const { q } = require("./db");
require("./config");

const VERSION = "v27.0";
const kv = (key) => q.get("SELECT value FROM config WHERE key=?", key)?.value || "";
const set = (key, value) => q.run("INSERT INTO config (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, String(value));
const direct = () => process.env.IG_PROVIDER === "meta";
const accountId = () => process.env.IG_ACCOUNT_ID || "";
const appId = () => process.env.IG_APP_ID || "";
const appSecret = () => process.env.IG_APP_SECRET || "";
const token = () => kv("ig_meta_access_token") || process.env.IG_ACCESS_TOKEN || "";

async function renew() {
  if (!direct() || !token() || !appId() || !appSecret()) return { ok: false, error: "Meta credentials missing" };
  const u = new URL(`https://graph.facebook.com/${VERSION}/oauth/access_token`);
  u.search = new URLSearchParams({
    grant_type: "fb_exchange_token", client_id: appId(), client_secret: appSecret(),
    set_token_expires_in_60_days: "true", fb_exchange_token: token(),
  }).toString();
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) return { ok: false, status: r.status, error: j.error?.message || "Meta token renewal failed" };
  set("ig_meta_access_token", j.access_token);
  set("ig_meta_expires_at", Date.now() + Number(j.expires_in || 5184000) * 1000);
  return { ok: true };
}

let renewalTimer;
function start() {
  if (!direct() || renewalTimer) return;
  if (!kv("ig_meta_started_at")) set("ig_meta_started_at", new Date().toISOString());
  // Rotate before the 60-day expiry. Keep the original env token as a bootstrap value.
  async function checkRenewal() {
    const expiry = Number(kv("ig_meta_expires_at") || 0);
    if (!expiry || expiry - Date.now() < 14 * 86400000) {
      try {
        const result = await renew();
        if (!result.ok) console.error("meta token renewal:", result.error);
      } catch (e) { console.error("meta token renewal:", e.message); }
    }
  }
  renewalTimer = setInterval(checkRenewal, 24 * 3600000);
  renewalTimer.unref();
  // The bootstrap token may be close to expiry; check it at startup.
  checkRenewal().catch((e) => console.error("meta token renewal:", e.message));
}

async function send(recipientId, text) {
  if (!direct() || !accountId() || !token()) return { ok: false, status: 0, error: "Meta messaging not configured" };
  const r = await fetch(`https://graph.facebook.com/${VERSION}/${encodeURIComponent(accountId())}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: String(recipientId) }, message: { text: String(text).slice(0, 1000) } }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, id: j.message_id || null, error: j.error?.message || null };
}

module.exports = { direct, accountId, token, renew, start, send };
