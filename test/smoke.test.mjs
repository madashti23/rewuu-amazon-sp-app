import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rewuu-sp-test-'));
process.env.DATA_DIR = tmp;
process.env.SPAPI_APP_ID = 'amzn1.sellerapps.app.test-app-id';
process.env.NODE_ENV = 'test';

const { buildConsentUrl, config } = await import('../src/sp-api.mjs');
const { load, save } = await import('../src/store.mjs');
const { server } = await import('../src/server.mjs');

test('buildConsentUrl includes application_id, state and optional beta', () => {
  const url = new URL(buildConsentUrl('state-123', { SPAPI_APP_ID: 'amzn1.sellerapps.app.test' }));
  assert.equal(url.origin + url.pathname, 'https://sellercentral.amazon.com/apps/authorize/consent');
  assert.equal(url.searchParams.get('application_id'), 'amzn1.sellerapps.app.test');
  assert.equal(url.searchParams.get('state'), 'state-123');
  assert.equal(url.searchParams.get('version'), null);
  const beta = new URL(buildConsentUrl('s', { SPAPI_APP_ID: 'app', SPAPI_DRAFT: '1' }));
  assert.equal(beta.searchParams.get('version'), 'beta');
});

test('config defaults', () => {
  const cfg = config({});
  assert.equal(cfg.region, 'na');
  assert.deepEqual(cfg.marketplaceIds, ['ATVPDKIKX0DER']);
  assert.equal(cfg.redirectUri, 'http://localhost:8787/oauth/callback');
});

test('store roundtrip and link-ready endpoint', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.ok, true);

  const link = await (await fetch(`${base}/rewuu/link-ready`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ feedback_url: 'https://rewuu.com/f/sample', order: '111-2222222-3333333', expires: '2026-12-31T00:00:00Z' }),
  })).json();
  assert.equal(link.ok, true);
  assert.equal(link.stored, 1);

  const outbox = await (await fetch(`${base}/outbox`)).json();
  assert.equal(outbox.count, 1);
  assert.equal(outbox.outbox[0].order, '111-2222222-3333333');

  const stored = load();
  assert.equal(stored.orders['111-2222222-3333333'].feedbackUrl, 'https://rewuu.com/f/sample');
  save(stored);
  assert.ok(fs.existsSync(path.join(tmp, 'store.json')));

  await new Promise((resolve) => server.close(resolve));
});
