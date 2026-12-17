# Rewuu Feedback Forms — Amazon Selling Partner API app

Rewuu Feedback Forms is AI customer feedback software. This repository is the minimal Selling Partner API (SP-API) app that connects an Amazon seller account with Rewuu Feedback Forms.

## What it does

1. A seller connects their Amazon seller account through Amazon's OAuth authorization flow (Selling Partner Appstore / website authorization workflow).
2. The app calls the Orders API (`getOrders`) to read the seller's orders that have shipped.
3. For each shipped order the app checks the Solicitations API and asks Amazon to send the buyer a product review and seller feedback request (`createProductReviewAndSellerFeedbackSolicitation`).
4. Rewuu can also issue an individual Rewuu feedback form link for an order. When that link is ready, Rewuu sends it to `POST /rewuu/link-ready` (a Rewuu direct request). The app stores the link in its outbox next to the order.
5. The seller reads customer answers in their Rewuu inbox.

## What this app does not do

- It does not read or store buyer contact details. Only order identifiers, status and marketplace are kept.
- It does not send free-form buyer messages. Amazon's Messaging API only permits the message types described in the SP-API docs; Amazon's Solicitations API is the supported path to ask a buyer for a product review and seller feedback after an order.

## SP-API roles

| Role | Used for |
| --- | --- |
| Direct-to-Consumer Shipping (Restricted) | Orders API `getOrders` |
| Buyer Solicitation | Solicitations API `getSolicitationActionsForOrder`, `createProductReviewAndSellerFeedbackSolicitation` |

Restricted roles go through Amazon's review before a public app can use them in production.

## Setup

Requirements: Node.js 20 or later. No dependencies to install.

```sh
cp .env.example .env
# fill in the values, then load them into the environment
set -a; . ./.env; set +a
node src/server.mjs
```

Register the app in the Amazon Solution Provider Portal with:

- **Log-in URI:** `https://<your-host>/oauth/login`
- **Redirect URI:** `https://<your-host>/oauth/callback`

Set `SPAPI_DRAFT=1` to add `version=beta` to the authorization URL while the app is in Draft state.

### Open endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/` | Status page |
| GET | `/health` | Health check |
| GET | `/oauth/start` | Start the website authorization workflow (redirects to Seller Central) |
| GET | `/oauth/login` | Log-in URI for the Selling Partner Appstore authorization workflow |
| GET | `/oauth/callback` | Redirect URI: exchanges `spapi_oauth_code` for LWA tokens and stores the refresh token |
| POST | `/orders/poll` | `getOrders` for shipped orders; body `{ "sellingPartnerId": "...", "lastUpdatedAfter": "ISO-8601" }` |
| POST | `/solicit` | Request a product review and seller feedback for one order; body `{ "sellingPartnerId": "...", "orderId": "..." }` |
| POST | `/rewuu/link-ready` | Rewuu direct request receiver for an individual feedback link |
| GET | `/outbox` | Stored feedback links and their orders |

### Rewuu direct request

In Rewuu, open **Settings → Integrations → Requests**, add a request and choose **An individual link is ready**. Use `POST https://<your-host>/rewuu/link-ready` with a JSON body such as:

```json
{ "feedback_url": "{{link}}", "order": "{{references.order_id}}", "expires": "{{expires_at}}" }
```

Set `REWUU_DIRECT_REQUEST_TOKEN` and send it as `Authorization: Bearer <token>` to protect the endpoint.

## Files

- `src/server.mjs` — HTTP routes
- `src/sp-api.mjs` — LWA token exchange and SP-API calls
- `src/store.mjs` — local JSON store (written to `data/store.json`, ignored by git)
- `test/smoke.test.mjs` — smoke tests (`npm test`)
- `LISTING.md` — the Selling Partner Appstore listing copy
- `rewuu-512.png` — app logo

## License

MIT — see [LICENSE](LICENSE).

Support: madashti23@gmail.com · https://rewuu.com
