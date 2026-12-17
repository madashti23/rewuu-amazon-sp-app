// Minimal Amazon Selling Partner API (SP-API) client for Rewuu Feedback Forms.
// Zero dependencies. Node.js 20+.

const REGION_ENDPOINTS = {
  na: 'https://sellingpartnerapi-na.amazon.com',
  eu: 'https://sellingpartnerapi-eu.amazon.com',
  fe: 'https://sellingpartnerapi-fe.amazon.com',
};

export function config(env = process.env) {
  return {
    appId: env.SPAPI_APP_ID || '',
    clientId: env.LWA_CLIENT_ID || '',
    clientSecret: env.LWA_CLIENT_SECRET || '',
    region: (env.SPAPI_REGION || 'na').toLowerCase(),
    redirectUri: env.SPAPI_REDIRECT_URI || 'http://localhost:8787/oauth/callback',
    marketplaceIds: (env.SPAPI_MARKETPLACE_IDS || 'ATVPDKIKX0DER')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    draft: env.SPAPI_DRAFT === '1',
    sandbox: env.SPAPI_SANDBOX === '1',
  };
}

// Seller Central authorization URI (Selling Partner Appstore / website authorization flow).
export function buildConsentUrl(state, env = process.env) {
  const cfg = config(env);
  if (!cfg.appId) throw new Error('SPAPI_APP_ID is not set');
  if (!state) throw new Error('state is required');
  const u = new URL('https://sellercentral.amazon.com/apps/authorize/consent');
  u.searchParams.set('application_id', cfg.appId);
  u.searchParams.set('state', state);
  if (cfg.draft) u.searchParams.set('version', 'beta');
  return u.toString();
}

async function lwaPost(params) {
  const res = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok) {
    throw new Error(`LWA token request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return data;
}

// Exchange the spapi_oauth_code returned to the redirect URI for LWA tokens.
export async function exchangeCode(code, redirectUri, env = process.env) {
  const cfg = config(env);
  return lwaPost({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  });
}

// Exchange a stored refresh token for an access token.
export async function getAccessToken(refreshToken, env = process.env) {
  const cfg = config(env);
  const data = await lwaPost({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  });
  return data.access_token;
}

export async function spapiFetch(pathname, { method = 'GET', accessToken, body, env = process.env } = {}) {
  const cfg = config(env);
  const base = cfg.sandbox
    ? `https://sandbox.sellingpartnerapi-${cfg.region}.amazon.com`
    : REGION_ENDPOINTS[cfg.region];
  if (!base) throw new Error(`Unknown SPAPI_REGION: ${cfg.region}`);
  const url = new URL(pathname, base);
  const res = await fetch(url, {
    method,
    headers: {
      'x-amz-access-token': accessToken,
      'content-type': 'application/json',
      'user-agent': 'rewuu-amazon-sp-app/0.1.0',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
  return { status: res.status, ok: res.ok, data };
}

// Orders API v0: list orders last updated after a time, optionally filtered by status.
// Role: Direct-to-Consumer Shipping (Restricted).
export async function getOrders(accessToken, { lastUpdatedAfter, orderStatuses = ['Shipped'], marketplaceIds, env = process.env } = {}) {
  const cfg = config(env);
  if (!lastUpdatedAfter) throw new Error('lastUpdatedAfter is required (ISO 8601)');
  const qs = new URLSearchParams();
  qs.set('MarketplaceIds', (marketplaceIds || cfg.marketplaceIds).join(','));
  qs.set('OrderStatuses', orderStatuses.join(','));
  qs.set('LastUpdatedAfter', lastUpdatedAfter);
  qs.set('MaxResultsPerPage', '100');
  return spapiFetch(`/orders/v0/orders?${qs.toString()}`, { accessToken, env });
}

// Solicitations API v1: list the solicitation actions available for an order.
// Role: Buyer Solicitation (or Product Listing).
export async function getSolicitationActions(accessToken, amazonOrderId, marketplaceIds, env = process.env) {
  const cfg = config(env);
  const qs = new URLSearchParams({ marketplaceIds: (marketplaceIds || cfg.marketplaceIds).join(',') });
  return spapiFetch(
    `/solicitations/v1/orders/${encodeURIComponent(amazonOrderId)}?${qs.toString()}`,
    { accessToken, env },
  );
}

// Solicitations API v1: send Amazon's product review and seller feedback request for an order.
// Returns 201 (or 200) when the solicitation was created; a second attempt returns 403.
export async function requestReview(accessToken, amazonOrderId, marketplaceIds, env = process.env) {
  const cfg = config(env);
  const qs = new URLSearchParams({ marketplaceIds: (marketplaceIds || cfg.marketplaceIds).join(',') });
  return spapiFetch(
    `/solicitations/v1/orders/${encodeURIComponent(amazonOrderId)}/solicitations/productReviewAndSellerFeedback?${qs.toString()}`,
    { method: 'POST', accessToken, env },
  );
}
