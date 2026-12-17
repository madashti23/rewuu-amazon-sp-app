// Rewuu Feedback Forms - Amazon Selling Partner API app (minimal reference server).
// Node.js 20+, zero dependencies. Run: node src/server.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { config, buildConsentUrl, exchangeCode, getAccessToken, getOrders, getSolicitationActions, requestReview } from './sp-api.mjs';
import { load, save } from './store.mjs';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function html(res, status, title, body) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.55;color:#1c1c1c}h1{font-size:1.5rem}a{color:#0b57d0}code{background:#f2f2f2;padding:2px 5px;border-radius:4px}</style>
</head><body>${body}</body></html>`);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid JSON body'); }
}

function newState() {
  return crypto.randomBytes(24).toString('base64url');
}

function getSeller(store, sellingPartnerId) {
  const seller = store.sellers[sellingPartnerId];
  if (!seller) throw new Error(`No seller authorization stored for ${sellingPartnerId}`);
  return seller;
}

async function handle(req, res) {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = u.pathname;
  const cfg = config();

  if (req.method === 'GET' && p === '/') {
    const store = load();
    return html(res, 200, 'Rewuu Feedback Forms - Amazon SP-API app', `
      <h1>Rewuu Feedback Forms - Amazon SP-API app</h1>
      <p>AI customer feedback software for Amazon sellers. This minimal service connects a seller account through the
      Selling Partner API, checks shipped orders, requests a product review and seller feedback for eligible orders,
      and keeps the per-order Rewuu feedback form link in an outbox.</p>
      <ul>
        <li><a href="/oauth/start">Connect an Amazon seller account</a></li>
        <li><a href="/health">Health</a></li>
        <li><a href="/outbox">Feedback link outbox</a> (${store.outbox.length} entries)</li>
      </ul>
      <p>Roles used: Direct-to-Consumer Shipping (Restricted) for orders; Buyer Solicitation for review requests.</p>`);
  }

  if (req.method === 'GET' && p === '/health') {
    return json(res, 200, { ok: true, service: 'rewuu-amazon-sp-app', region: cfg.region });
  }

  // Website authorization workflow: redirect the seller to Seller Central to approve the app.
  if (req.method === 'GET' && p === '/oauth/start') {
    const state = newState();
    const store = load();
    store.states[state] = { kind: 'consent', createdAt: new Date().toISOString() };
    save(store);
    let url;
    try { url = buildConsentUrl(state); } catch (e) { return json(res, 500, { error: e.message }); }
    res.writeHead(302, { location: url });
    return res.end();
  }

  // Selling Partner Appstore authorization workflow - Log-in URI.
  // Amazon sends: amazon_callback_uri, amazon_state, selling_partner_id.
  if (req.method === 'GET' && p === '/oauth/login') {
    const amazonCallbackUri = u.searchParams.get('amazon_callback_uri');
    const amazonState = u.searchParams.get('amazon_state');
    const sellingPartnerId = u.searchParams.get('selling_partner_id');
    if (!amazonCallbackUri || !amazonState || !sellingPartnerId) {
      return json(res, 400, { error: 'amazon_callback_uri, amazon_state and selling_partner_id are required' });
    }
    const state = newState();
    const store = load();
    store.states[state] = {
      kind: 'appstore',
      amazonState,
      amazonCallbackUri,
      sellingPartnerId,
      createdAt: new Date().toISOString(),
    };
    save(store);
    const back = new URL(amazonCallbackUri);
    back.searchParams.set('amazon_state', amazonState);
    back.searchParams.set('state', state);
    back.searchParams.set('redirect_uri', cfg.redirectUri);
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }

  // Redirect URI - Amazon sends spapi_oauth_code, selling_partner_id, state.
  if (req.method === 'GET' && p === '/oauth/callback') {
    const code = u.searchParams.get('spapi_oauth_code');
    const sellingPartnerId = u.searchParams.get('selling_partner_id');
    const state = u.searchParams.get('state');
    if (!code || !sellingPartnerId || !state) {
      return json(res, 400, { error: 'spapi_oauth_code, selling_partner_id and state are required' });
    }
    const store = load();
    const pending = store.states[state];
    if (!pending) return json(res, 400, { error: 'unknown or expired state' });
    delete store.states[state];
    let tokens;
    try {
      tokens = await exchangeCode(code, cfg.redirectUri);
    } catch (e) {
      save(store);
      return json(res, 502, { error: e.message });
    }
    const now = new Date().toISOString();
    const existing = store.sellers[sellingPartnerId] || {};
    store.sellers[sellingPartnerId] = {
      sellingPartnerId,
      refreshToken: tokens.refresh_token,
      marketplaceIds: existing.marketplaceIds || cfg.marketplaceIds,
      createdAt: existing.createdAt || now,
      updatedAt: now,
    };
    save(store);
    return html(res, 200, 'Connected - Rewuu Feedback Forms', `
      <h1>Connected</h1>
      <p>Amazon seller account <code>${escapeHtml(sellingPartnerId)}</code> is connected to Rewuu Feedback Forms.</p>
      <p>Next: <code>POST /orders/poll</code> to read shipped orders.</p>`);
  }

  // Poll shipped orders for one or all connected sellers.
  if (req.method === 'POST' && p === '/orders/poll') {
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const store = load();
    const sellingPartnerIds = body.sellingPartnerId ? [body.sellingPartnerId] : Object.keys(store.sellers);
    if (!sellingPartnerIds.length) return json(res, 400, { error: 'no connected seller; run /oauth/start first' });
    const lastUpdatedAfter = body.lastUpdatedAfter || new Date(Date.now() - 7 * 864e5).toISOString();
    const summary = [];
    for (const id of sellingPartnerIds) {
      try {
        const seller = getSeller(store, id);
        const accessToken = await getAccessToken(seller.refreshToken);
        const r = await getOrders(accessToken, {
          lastUpdatedAfter,
          marketplaceIds: seller.marketplaceIds,
          orderStatuses: body.orderStatuses || ['Shipped'],
        });
        if (!r.ok) { summary.push({ sellingPartnerId: id, error: r.status, detail: r.data }); continue; }
        const orders = r.data?.payload?.Orders || [];
        let added = 0;
        for (const o of orders) {
          if (!store.orders[o.AmazonOrderId]) {
            store.orders[o.AmazonOrderId] = {
              amazonOrderId: o.AmazonOrderId,
              sellingPartnerId: id,
              orderStatus: o.OrderStatus,
              purchaseDate: o.PurchaseDate,
              marketplaceId: o.MarketplaceId,
              solicited: false,
            };
            added += 1;
          }
        }
        summary.push({ sellingPartnerId: id, found: orders.length, added });
      } catch (e) {
        summary.push({ sellingPartnerId: id, error: e.message });
      }
    }
    save(store);
    return json(res, 200, { ok: true, lastUpdatedAfter, summary });
  }

  // Ask Amazon to send the product review and seller feedback request for one shipped order.
  if (req.method === 'POST' && p === '/solicit') {
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const { sellingPartnerId, orderId, marketplaceId } = body;
    if (!sellingPartnerId || !orderId) return json(res, 400, { error: 'sellingPartnerId and orderId are required' });
    const store = load();
    try {
      const seller = getSeller(store, sellingPartnerId);
      const accessToken = await getAccessToken(seller.refreshToken);
      const marketplaces = marketplaceId ? [marketplaceId] : seller.marketplaceIds;
      const actions = await getSolicitationActions(accessToken, orderId, marketplaces);
      if (!actions.ok) return json(res, 502, { step: 'getSolicitationActionsForOrder', status: actions.status, data: actions.data });
      const available = actions.data?._links?.actions || actions.data?._embedded?.actions || [];
      const hasReview = Array.isArray(available) && available.some((a) => {
        const href = a?.href || a?._links?.self?.href || '';
        return String(href).includes('productReviewAndSellerFeedback');
      });
      if (!hasReview) return json(res, 409, { error: 'productReviewAndSellerFeedback is not available for this order', data: actions.data });
      const result = await requestReview(accessToken, orderId, marketplaces);
      if (result.ok) {
        store.orders[orderId] = { ...(store.orders[orderId] || { amazonOrderId: orderId }), solicited: true, solicitedAt: new Date().toISOString() };
        save(store);
      }
      return json(res, result.ok ? 200 : 502, { step: 'createProductReviewAndSellerFeedbackSolicitation', status: result.status, data: result.data });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  // Rewuu direct request receiver: when an individual link is ready, Rewuu POSTs it here.
  // Configure in Rewuu: Settings -> Integrations -> Requests -> "An individual link is ready".
  // Body example: {"feedback_url":"{{link}}","order":"{{references.order_id}}","expires":"{{expires_at}}"}
  if (req.method === 'POST' && p === '/rewuu/link-ready') {
    const expected = process.env.REWUU_DIRECT_REQUEST_TOKEN;
    if (expected) {
      const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (got !== expected) return json(res, 401, { error: 'unauthorized' });
    }
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!body.feedback_url) return json(res, 400, { error: 'feedback_url is required' });
    const store = load();
    const entry = {
      feedbackUrl: body.feedback_url,
      order: body.order || body.order_id || null,
      expiresAt: body.expires || body.expires_at || null,
      receivedAt: new Date().toISOString(),
    };
    store.outbox.push(entry);
    if (entry.order) {
      store.orders[entry.order] = { ...(store.orders[entry.order] || { amazonOrderId: entry.order }), feedbackUrl: entry.feedbackUrl };
    }
    save(store);
    return json(res, 200, { ok: true, stored: store.outbox.length });
  }

  if (req.method === 'GET' && p === '/outbox') {
    const store = load();
    return json(res, 200, { count: store.outbox.length, outbox: store.outbox });
  }

  return json(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) json(res, 500, { error: e.message });
    else res.end();
  });
});

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, HOST, () => {
    console.log(`Rewuu Feedback Forms SP-API app listening on http://${HOST}:${PORT}`);
  });
}

export { server, handle };
