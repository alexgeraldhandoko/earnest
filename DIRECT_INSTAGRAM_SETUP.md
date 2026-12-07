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
| `QW_CLIENT_ID` | Optional override. The existing public client `Alexander-Gerald` is built into this deployment. |

Render already has `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Its database stores rotated Meta and QwenWork tokens across restarts. The existing QwenWork client has a fixed callback on the old page. To authorize Render without that page handling a code or token:

1. Open `https://earnest-g2kz.onrender.com/api/qwenwork-oauth/fragment-start` in a browser and log into the **personal** QwenWork account.
2. QwenWork redirects the browser to the old callback with the one-time code after `#` in the address bar. The old page says “Missing code or state.” This is expected: browsers do not send the fragment to the old page's server.
3. Copy the **entire address-bar URL** into the form at `https://earnest-g2kz.onrender.com/api/qwenwork-oauth/fragment-finish`. Do not paste it into chat. Render exchanges the code directly with QwenWork and stores its own refresh token. The old page supplies no token and is not used after this one-time login.
4. Confirm Render's QwenWork status shows authorization. Set the Meta variables above and `IG_PROVIDER=meta`. Then change Meta's Instagram `messages` webhook callback to `https://earnest-g2kz.onrender.com/api/ig-webhook` with the same verify token.

The personal-account login completed on December 7, 2026. Render exchanged the authorization code for its own access and refresh tokens and showed “QwenWork connected to Render.” The direct Meta variables are set on Render, and Meta's `messages` webhook callback is now `https://earnest-g2kz.onrender.com/api/ig-webhook`. Meta accepted the callback verification. A separate Instagram account sent one test DM and received an AI reply on December 7. The existing `QW_REDIRECT_URI` Render setting is only for a separately registered client and is not used by the fragment path.

Meta currently labels `instagram_manage_messages` “Ready for testing.” The App Review request that includes this permission is “Not submitted.” This is separate from the app's “Live” publication status. Meta says App Review is required to access message data from people without a role on the app; do not claim general customer coverage until that review is approved and a non-role DM succeeds.

The current Render Free plan sleeps after 15 minutes without incoming requests. A paid always-on web service plan is required for continuous response. The lowest plan shown in the current Render dashboard is `$7/month` for `0.5 CPU` and `512 MB RAM`.

Send one DM from a separate Instagram account and confirm: the Render admin inbox receives it, the AI reply uses QwenWork, and the reply appears in Instagram. Check the Render `/api/admin/dm-status` endpoint for errors. This one DM uses one QwenWork AI reply.
