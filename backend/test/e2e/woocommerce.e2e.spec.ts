import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, login, startApp, type TestCtx } from './helpers.js';

let ctx: TestCtx;
let token: string;
const SECRET = 'e2e-webhook-secret-not-real-0123456789';

const order = (over: Record<string, unknown> = {}) => ({
  id: 990001,
  number: '990001',
  status: 'processing',
  currency: 'INR',
  date_created_gmt: '2026-12-10T05:00:00',
  date_modified_gmt: '2026-12-10T05:00:00',
  total: '7450.00',
  customer_id: 0,
  billing: { first_name: 'Ramesh', last_name: 'Kumar', email: 'ramesh.e2e@example.com', phone: '9416011223', city: 'Hisar', state: 'HR', postcode: '125001', country: 'IN', address_1: '', address_2: '' },
  shipping: {},
  line_items: [{ id: 1, name: 'HD-3086 Wheat Seed', product_id: 501, variation_id: 0, quantity: 2, total: '7450.00', sku: 'HD3086' }],
  refunds: [],
  ...over,
});

function signed(body: unknown, deliveryId: string, topic = 'order.created') {
  const raw = JSON.stringify(body);
  return {
    rawBody: raw,
    headers: {
      'content-type': 'application/json',
      'x-wc-webhook-topic': topic,
      'x-wc-webhook-delivery-id': deliveryId,
      'x-wc-webhook-signature': createHmac('sha256', SECRET).update(raw).digest('base64'),
    },
  };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  ctx = await startApp();
  token = (await login(ctx.app)).token;
  const r = await call(ctx.app, 'PUT', '/settings/woocommerce', { token, body: { webhookSecret: SECRET } });
  expect(r.status).toBe(200);
});
afterAll(async () => {
  await ctx?.app.close();
});

describe('WooCommerce webhooks', () => {
  it('rejects an unsigned or wrongly signed delivery', async () => {
    const body = order();
    const r = await call(ctx.app, 'POST', '/webhooks/woocommerce', { rawBody: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-wc-webhook-topic': 'order.created', 'x-wc-webhook-signature': 'bad' } });
    expect(r.status).toBe(401);
    expect(await ctx.prisma.order.count({ where: { wooOrderId: 990001 } })).toBe(0);
  });

  it('accepts a signed order, creates a guest profile and is idempotent on redelivery', async () => {
    const s = signed(order(), 'e2e-delivery-1');
    const r = await call(ctx.app, 'POST', '/webhooks/woocommerce', s);
    expect(r.status).toBeLessThan(300);
    expect(r.body.ok).toBe(true);
    const saved = await waitFor(() => ctx.prisma.order.findFirst({ where: { wooOrderId: 990001 }, include: { customer: true } }));
    expect(Number(saved.total)).toBe(7450);
    expect(saved.customer?.state).toBe('Haryana');
    expect(saved.customer?.mobile).toBe('+919416011223');

    const again = await call(ctx.app, 'POST', '/webhooks/woocommerce', s);
    expect(again.body.duplicate).toBe(true);
    expect(await ctx.prisma.order.count({ where: { wooOrderId: 990001 } })).toBe(1);
  });

  it('applies a later update with a refund and recomputes customer stats', async () => {
    const s = signed(order({ status: 'completed', date_modified_gmt: '2026-12-11T05:00:00', refunds: [{ id: 77, total: '-1350.00', reason: 'damaged' }] }), 'e2e-delivery-2', 'order.updated');
    expect((await call(ctx.app, 'POST', '/webhooks/woocommerce', s)).status).toBeLessThan(300);
    const c = await waitFor(async () => {
      const o = await ctx.prisma.order.findFirst({ where: { wooOrderId: 990001 }, include: { customer: true } });
      return o?.status === 'completed' ? o.customer : null;
    });
    expect(Number(c!.totalSpend)).toBe(6100);
  });

  it('ignores an out-of-date update', async () => {
    const s = signed(order({ status: 'on-hold', date_modified_gmt: '2026-12-09T05:00:00' }), 'e2e-delivery-3', 'order.updated');
    expect((await call(ctx.app, 'POST', '/webhooks/woocommerce', s)).status).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 1000));
    const o = await ctx.prisma.order.findFirstOrThrow({ where: { wooOrderId: 990001 } });
    expect(o.status).toBe('completed');
  });

  it('order detail is readable and the connection test fails honestly without store credentials', async () => {
    const o = await ctx.prisma.order.findFirstOrThrow({ where: { wooOrderId: 990001 } });
    const r = await call(ctx.app, 'GET', `/orders/${o.id}`, { token });
    expect(r.status).toBe(200);
    // Integration calls that need credentials fail honestly instead of pretending.
    const test = await call(ctx.app, 'POST', '/settings/woocommerce/test', { token, body: {} });
    expect(test.status).toBeGreaterThanOrEqual(400);
  });
});
