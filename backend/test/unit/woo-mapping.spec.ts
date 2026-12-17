import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  mapOrder,
  mapProduct,
  money,
  topicResource,
  verifyWooSignature,
  wooDate,
  wooSignature,
  type WooOrderPayload,
} from '../../src/modules/woocommerce/woo-mapping.js';

const SECRET = 'unit-test-secret';
const BODY = JSON.stringify({ id: 48213, status: 'processing', total: '7450.00' });

describe('WooCommerce webhook signature', () => {
  it('is base64 HMAC-SHA256 of the raw body', () => {
    const expected = createHmac('sha256', SECRET).update(BODY).digest('base64');
    expect(wooSignature(BODY, SECRET)).toBe(expected);
    expect(wooSignature(Buffer.from(BODY), SECRET)).toBe(expected);
  });

  it('accepts a valid signature (string or Buffer body, surrounding whitespace)', () => {
    const sig = wooSignature(BODY, SECRET);
    expect(verifyWooSignature(BODY, SECRET, sig)).toBe(true);
    expect(verifyWooSignature(Buffer.from(BODY), SECRET, ` ${sig} `)).toBe(true);
  });

  it('rejects a signature made with another secret', () => {
    expect(verifyWooSignature(BODY, SECRET, wooSignature(BODY, 'other-secret'))).toBe(false);
  });

  it('rejects a body that was changed after signing', () => {
    const sig = wooSignature(BODY, SECRET);
    expect(verifyWooSignature(BODY.replace('7450', '1'), SECRET, sig)).toBe(false);
  });

  it('rejects missing header, missing body, missing secret and malformed values', () => {
    const sig = wooSignature(BODY, SECRET);
    expect(verifyWooSignature(BODY, SECRET, undefined)).toBe(false);
    expect(verifyWooSignature(undefined, SECRET, sig)).toBe(false);
    expect(verifyWooSignature(BODY, '', sig)).toBe(false);
    expect(verifyWooSignature(BODY, SECRET, 'short')).toBe(false);
    expect(verifyWooSignature(BODY, SECRET, sig.slice(0, -2))).toBe(false);
  });
});

describe('wooDate', () => {
  it('treats *_gmt values without a zone as UTC', () => {
    expect(wooDate('2026-12-02T05:14:00')?.toISOString()).toBe('2026-12-02T05:14:00.000Z');
  });
  it('keeps an explicit zone', () => {
    expect(wooDate('2026-12-02T10:44:00+05:30')?.toISOString()).toBe('2026-12-02T05:14:00.000Z');
  });
  it('returns null for empty or invalid values', () => {
    expect(wooDate(null)).toBeNull();
    expect(wooDate('not a date')).toBeNull();
  });
});

describe('money', () => {
  it('parses WooCommerce decimal strings and rounds to paise', () => {
    expect(money('7450.00')).toBe(7450);
    expect(money('-1350.50')).toBe(-1350.5);
    expect(money('99.999')).toBe(100);
    expect(money(undefined)).toBe(0);
    expect(money('abc')).toBe(0);
  });
});

const registeredOrder: WooOrderPayload = {
  id: 48213,
  number: '48213',
  status: 'completed',
  currency: 'INR',
  date_created_gmt: '2026-12-02T05:14:00',
  date_modified_gmt: '2026-12-05T06:00:00',
  date_paid_gmt: '2026-12-02T05:15:00',
  date_completed_gmt: '2026-12-05T06:00:00',
  total: '7450.00',
  shipping_total: '200.00',
  discount_total: '0.00',
  customer_id: 3318,
  payment_method_title: 'Cash on delivery',
  billing: {
    first_name: ' gurpreet ',
    last_name: 'SINGH',
    address_1: 'VPO Rampura',
    address_2: '',
    city: 'bathinda',
    state: 'PB',
    postcode: '151 103',
    country: 'IN',
    email: ' Gurpreet.Singh@Example.com ',
    phone: '098140 22999',
  },
  shipping: { first_name: 'Gurpreet', last_name: 'Singh', state: 'PB' },
  line_items: [
    { id: 1, name: 'HD-3086 Wheat Seed', product_id: 501, quantity: 2, subtotal: '5900.00', total: '5900.00', price: 2950, sku: 'WS-3086' },
    {
      id: 2,
      name: 'Bio NPK Granules',
      product_id: 777,
      variation_id: 778,
      quantity: 1,
      subtotal: '1350.00',
      total: '1350.00',
      meta_data: [
        { key: '_reduced_stock', value: '1' },
        { key: 'pa_pack-size', value: '25-kg', display_key: 'Pack size', display_value: '<p>25 kg</p>' },
      ],
    },
  ],
  refunds: [{ id: 9001, reason: ' Damaged bag ', total: '-1350.00', date_created_gmt: '2026-12-05T06:00:00' }],
};

describe('mapOrder', () => {
  const m = mapOrder(registeredOrder);

  it('maps identifiers, status and totals', () => {
    expect(m).toMatchObject({
      wooOrderId: 48213,
      number: '48213',
      status: 'completed',
      currency: 'INR',
      total: 7450,
      subtotal: 7250,
      shippingTotal: 200,
      discountTotal: 0,
      paymentMethodTitle: 'Cash on delivery',
      wooCustomerId: 3318,
      isGuest: false,
    });
  });

  it('normalises billing contact details like other CRM entry points', () => {
    expect(m.billingName).toBe('gurpreet SINGH'); // whitespace collapsed; case kept as entered
    expect(m.billingPhone).toBe('+919814022999');
    expect(m.billingEmail).toBe('gurpreet.singh@example.com');
    expect(m.billingState).toBe('Punjab');
    expect(m.billing.city).toBe('bathinda'); // raw block kept as received
  });

  it('converts dates as UTC', () => {
    expect(m.placedAt.toISOString()).toBe('2026-12-02T05:14:00.000Z');
    expect(m.paidAt?.toISOString()).toBe('2026-12-02T05:15:00.000Z');
    expect(m.completedAt?.toISOString()).toBe('2026-12-05T06:00:00.000Z');
    expect(m.wooModifiedAt?.toISOString()).toBe('2026-12-05T06:00:00.000Z');
  });

  it('maps line items, deriving unit price and variation label', () => {
    expect(m.items).toEqual([
      { wooLineId: 1, wooProductId: 501, wooVariationId: null, name: 'HD-3086 Wheat Seed', sku: 'WS-3086', variationLabel: null, quantity: 2, price: 2950, total: 5900 },
      { wooLineId: 2, wooProductId: 777, wooVariationId: 778, name: 'Bio NPK Granules', sku: null, variationLabel: '25 kg', quantity: 1, price: 1350, total: 1350 },
    ]);
  });

  it('stores refunds as positive amounts and sums them', () => {
    expect(m.refunds).toEqual([{ wooRefundId: 9001, amount: 1350, reason: 'Damaged bag', refundedAt: new Date('2026-12-05T06:00:00Z') }]);
    expect(m.refundTotal).toBe(1350);
  });

  it('marks orders without a customer_id as guest orders', () => {
    const g = mapOrder({ id: 48212, status: 'processing', customer_id: 0, total: '980', billing: { first_name: 'Ramesh', last_name: 'Yadav', state: 'UP', phone: '9450011223' } });
    expect(g.isGuest).toBe(true);
    expect(g.wooCustomerId).toBeNull();
    expect(g.number).toBe('48212');
    expect(g.billingState).toBe('Uttar Pradesh');
    expect(g.billingEmail).toBeNull();
    expect(g.items).toEqual([]);
    expect(g.refundTotal).toBe(0);
  });

  it('keeps an unrecognised state as received instead of dropping it', () => {
    expect(mapOrder({ id: 1, status: 'pending', billing: { state: 'ZZ' } }).billingState).toBe('ZZ');
  });

  it('flags an invalid phone as unusable rather than storing it as a mobile', () => {
    expect(mapOrder({ id: 2, status: 'pending', billing: { phone: '12345' } }).billingPhone).toBeNull();
  });
});

describe('mapProduct and topics', () => {
  it('maps price and SKU', () => {
    expect(mapProduct({ id: 501, name: 'HD-3086 Wheat Seed', sku: 'WS-3086', price: '2950' } as never)).toMatchObject({ wooProductId: 501, sku: 'WS-3086' });
  });
  it('resolves topic resources', () => {
    expect(topicResource('order.updated')).toBe('order');
    expect(topicResource('customer.created')).toBe('customer');
    expect(topicResource('product.deleted')).toBe('product');
    expect(topicResource('coupon.created')).toBe('other');
  });
});
