# Direct Instagram and personal QwenWork setup

The Render server has a direct Meta mode. It receives signed Instagram message webhooks, stores the messages in its inbox, asks QwenWork for a reply, and sends that reply through Meta. In this mode it does not poll Outstand, accept Outstand webhooks, borrow QwenWork tokens, or use the backup AI provider.

## Required Render settings

Set these as private Render environment variables, not in Git:

| Variable | Purpose |
| --- | --- |
| `IG_PROVIDER=meta` | Enables the direct route after the other settings are ready. |
| `IG_APP_ID`, `IG_APP_SECRET` | Identify the existing Earnest Meta app and renew its system-user token. |
| `IG_ACCOUNT_ID`, `IG_ACCESS_TOKEN` | Identify @earnestapp.official and bootstrap direct Graph API access. |
| `IG_VERIFY_TOKEN` | Secret string entered both in Render and in Meta's webhook settings. |
| `QW_CLIENT_ID` | QwenWork OpenAPI client registered for Render. The old page's client ID is not suitable. |
| `QW_REDIRECT_URI` | `https://earnest-g2kz.onrender.com/api/qwenwork-oauth-callback` |

Render already has `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Its database stores rotated Meta and QwenWork tokens across restarts. Keep the webhook on the old page until Render is deployed, the Meta settings are present, and a **new QwenWork client is registered for the Render callback**. Set `IG_PROVIDER=meta`, then log into QwenWork at `/api/qwenwork-oauth/start` using the personal account. Once QwenWork reports a direct authorization, change Meta's Instagram `messages` webhook callback to `https://earnest-g2kz.onrender.com/api/ig-webhook` with the same verify token.

The current Render Free plan sleeps after 15 minutes without incoming requests. A paid always-on web service plan is required for continuous response. The lowest plan shown in the current Render dashboard is `$7/month` for `0.5 CPU` and `512 MB RAM`.

Before switching customers, send a DM from a test Instagram account and confirm: the Render admin inbox receives it, the AI reply uses QwenWork, and the reply appears in Instagram. Check the Render `/api/admin/dm-status` endpoint for errors. Do not switch Meta's callback until this test is ready to run.
