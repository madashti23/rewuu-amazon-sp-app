// Rewuu Feedback Forms - Amazon Selling Partner API app (Cloudflare Worker)
// Same routes as the Node server (src/server.mjs), ported to the Workers runtime.
// Zero external dependencies.

import {
  config,
  buildConsentUrl,
  exchangeCode,
  getAccessToken,
  getOrders,
  getSolicitationActions,
  requestReview,
} from './sp-api.mjs';

const KV_KEY = 'store';
const EMPTY = () => ({ sellers: {}, states: {}, orders: {}, outbox: [] });

function randomState() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function loadStore(env) {
  if (!env.SPAPI_KV) {
    globalThis.__spapiStore ||= EMPTY();
    return globalThis.__spapiStore;
  }
  try {
    const raw = await env.SPAPI_KV.get(KV_KEY);
    return raw ? { ...EMPTY(), ...JSON.parse(raw) } : EMPTY();
  } catch {
    return EMPTY();
  }
}

async function saveStore(env, store) {
  if (!env.SPAPI_KV) {
    globalThis.__spapiStore = store;
    return;
  }
  await env.SPAPI_KV.put(KV_KEY, JSON.stringify(store));
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function html(status, title, body) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.55;color:#1c1c1c}h1{font-size:1.5rem}a{color:#0b57d0}code{background:#f2f2f2;padding:2px 5px;border-radius:4px}</style>
</head><body>${body}</body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      return json(500, { error: e.message });
    }
  },
};

async function handle(request, env) {
  const u = new URL(request.url);
  const p = u.pathname;
  const cfg = config(env);

  if (request.method === 'GET' && p === '/') {
    const store = await loadStore(env);
    return html(200, 'Rewuu Feedback Forms - Amazon SP-API app', `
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

  if (request.method === 'GET' && p === '/health') {
    return json(200, { ok: true, service: 'rewuu-amazon-sp-app', region: cfg.region, store: Boolean(env.SPAPI_KV) });
  }

  if (request.method === 'GET' && p === '/oauth/start') {
    const state = randomState();
    const store = await loadStore(env);
    store.states[state] = { kind: 'consent', createdAt: new Date().toISOString() };
    await saveStore(env, store);
    let url;
    try { url = buildConsentUrl(state, env); } catch (e) { return json(500, { error: e.message }); }
    return Response.redirect(url, 302);
  }

  // Selling Partner Appstore authorization workflow - Log-in URI.
  if (request.method === 'GET' && p === '/oauth/login') {
    const amazonCallbackUri = u.searchParams.get('amazon_callback_uri');
    const amazonState = u.searchParams.get('amazon_state');
    const sellingPartnerId = u.searchParams.get('selling_partner_id');
    if (!amazonCallbackUri || !amazonState || !sellingPartnerId) {
      return json(400, { error: 'amazon_callback_uri, amazon_state and selling_partner_id are required' });
    }
    const state = randomState();
    const store = await loadStore(env);
    store.states[state] = {
      kind: 'appstore',
      amazonState,
      amazonCallbackUri,
      sellingPartnerId,
      createdAt: new Date().toISOString(),
    };
    await saveStore(env, store);
    const back = new URL(amazonCallbackUri);
    back.searchParams.set('amazon_state', amazonState);
    back.searchParams.set('state', state);
    back.searchParams.set('redirect_uri', cfg.redirectUri);
    return Response.redirect(back.toString(), 302);
  }

  // Redirect URI - Amazon sends spapi_oauth_code, selling_partner_id, state.
  if (request.method === 'GET' && p === '/oauth/callback') {
    const code = u.searchParams.get('spapi_oauth_code');
    const sellingPartnerId = u.searchParams.get('selling_partner_id');
    const state = u.searchParams.get('state');
    if (!code || !sellingPartnerId || !state) {
      return json(400, { error: 'spapi_oauth_code, selling_partner_id and state are required' });
    }
    const store = await loadStore(env);
    const pending = store.states[state];
    if (!pending) return json(400, { error: 'unknown or expired state' });
    delete store.states[state];
    let tokens;
    try {
      tokens = await exchangeCode(code, cfg.redirectUri, env);
    } catch (e) {
      await saveStore(env, store);
      return json(502, { error: e.message });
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
    await saveStore(env, store);
    return html(200, 'Connected - Rewuu Feedback Forms', `
      <h1>Connected</h1>
      <p>Amazon seller account <code>${esc(sellingPartnerId)}</code> is connected to Rewuu Feedback Forms.</p>
      <p>Next: <code>POST /orders/poll</code> to read shipped orders.</p>`);
  }

  if (request.method === 'POST' && p === '/orders/poll') {
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: 'invalid JSON' }); }
    const store = await loadStore(env);
    const sellingPartnerIds = body.sellingPartnerId ? [body.sellingPartnerId] : Object.keys(store.sellers);
    if (!sellingPartnerIds.length) return json(400, { error: 'no connected seller; run /oauth/start first' });
    const lastUpdatedAfter = body.lastUpdatedAfter || new Date(Date.now() - 7 * 864e5).toISOString();
    const summary = [];
    for (const id of sellingPartnerIds) {
      try {
        const seller = store.sellers[id];
        if (!seller) throw new Error(`No seller authorization stored for ${id}`);
        const accessToken = await getAccessToken(seller.refreshToken, env);
        const r = await getOrders(accessToken, {
          lastUpdatedAfter,
          marketplaceIds: seller.marketplaceIds,
          orderStatuses: body.orderStatuses || ['Shipped'],
          env,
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
    await saveStore(env, store);
    return json(200, { ok: true, lastUpdatedAfter, summary });
  }

  if (request.method === 'POST' && p === '/solicit') {
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: 'invalid JSON' }); }
    const { sellingPartnerId, orderId, marketplaceId } = body;
    if (!sellingPartnerId || !orderId) return json(400, { error: 'sellingPartnerId and orderId are required' });
    const store = await loadStore(env);
    try {
      const seller = store.sellers[sellingPartnerId];
      if (!seller) throw new Error(`No seller authorization stored for ${sellingPartnerId}`);
      const accessToken = await getAccessToken(seller.refreshToken, env);
      const marketplaces = marketplaceId ? [marketplaceId] : seller.marketplaceIds;
      const actions = await getSolicitationActions(accessToken, orderId, marketplaces, env);
      if (!actions.ok) return json(502, { step: 'getSolicitationActionsForOrder', status: actions.status, data: actions.data });
      const available = actions.data?._links?.actions || actions.data?._embedded?.actions || [];
      const hasReview = Array.isArray(available) && available.some((a) => {
        const href = a?.href || a?._links?.self?.href || '';
        return String(href).includes('productReviewAndSellerFeedback');
      });
      if (!hasReview) return json(409, { error: 'productReviewAndSellerFeedback is not available for this order', data: actions.data });
      const result = await requestReview(accessToken, orderId, marketplaces, env);
      if (result.ok) {
        store.orders[orderId] = { ...(store.orders[orderId] || { amazonOrderId: orderId }), solicited: true, solicitedAt: new Date().toISOString() };
        await saveStore(env, store);
      }
      return json(result.ok ? 200 : 502, { step: 'createProductReviewAndSellerFeedbackSolicitation', status: result.status, data: result.data });
    } catch (e) {
      return json(500, { error: e.message });
    }
  }

  if (request.method === 'POST' && p === '/rewuu/link-ready') {
    const expected = env.REWUU_DIRECT_REQUEST_TOKEN;
    if (expected) {
      const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (got !== expected) return json(401, { error: 'unauthorized' });
    }
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: 'invalid JSON' }); }
    if (!body.feedback_url) return json(400, { error: 'feedback_url is required' });
    const store = await loadStore(env);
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
    await saveStore(env, store);
    return json(200, { ok: true, stored: store.outbox.length });
  }

  if (request.method === 'GET' && p === '/outbox') {
    const store = await loadStore(env);
    return json(200, { count: store.outbox.length, outbox: store.outbox });
  }

  return json(404, { error: 'not found' });
}
