/**
 * Pure mapping between WooCommerce REST API v3 / webhook payloads and CRM records.
 * Kept free of Nest and Prisma so it can be unit-tested directly.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { normaliseEmail, normaliseName, normalisePhone, normalisePincode, normaliseState } from '../../common/normalise.js';

export interface WooAddress {
  first_name?: string;
  last_name?: string;
  company?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  email?: string;
  phone?: string;
}

export interface WooLineItem {
  id: number;
  name: string;
  product_id?: number;
  variation_id?: number;
  quantity: number;
  subtotal?: string;
  total?: string;
  price?: number | string;
  sku?: string;
  meta_data?: { key: string; value: unknown; display_key?: string; display_value?: unknown }[];
}

export interface WooOrderPayload {
  id: number;
  number?: string;
  status: string;
  currency?: string;
  date_created_gmt?: string;
  date_created?: string;
  date_modified_gmt?: string;
  date_modified?: string;
  date_paid_gmt?: string | null;
  date_completed_gmt?: string | null;
  total?: string;
  shipping_total?: string;
  discount_total?: string;
  customer_id?: number;
  payment_method_title?: string;
  billing?: WooAddress;
  shipping?: WooAddress;
  line_items?: WooLineItem[];
  refunds?: { id: number; reason?: string; total: string; date_created_gmt?: string }[];
}

export interface WooCustomerPayload {
  id: number;
  email?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
  date_created_gmt?: string;
  billing?: WooAddress;
  shipping?: WooAddress;
}

export interface WooProductPayload {
  id: number;
  name: string;
  sku?: string;
  type?: string;
  status?: string;
  price?: string;
  regular_price?: string;
  permalink?: string;
  categories?: { id: number; name: string; slug?: string }[];
  variations?: number[];
}

export interface WooVariationPayload {
  id: number;
  sku?: string;
  price?: string;
  attributes?: { name: string; option: string }[];
}

export const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending payment',
  processing: 'Processing',
  'on-hold': 'On hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
  failed: 'Failed',
  'checkout-draft': 'Draft',
  trash: 'Deleted in WooCommerce',
};

/** WooCommerce signs webhook bodies with base64(HMAC-SHA256(rawBody, secret)). */
export function wooSignature(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('base64');
}

export function verifyWooSignature(rawBody: Buffer | string | undefined, secret: string, header: string | undefined): boolean {
  if (!rawBody || !secret || !header) return false;
  const expected = Buffer.from(wooSignature(rawBody, secret));
  const given = Buffer.from(header.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function money(v: unknown): number {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? '0'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** WooCommerce *_gmt fields carry no zone suffix; treat them as UTC. */
export function wooDate(gmt?: string | null, local?: string | null): Date | null {
  const v = gmt || local;
  if (!v) return null;
  const d = new Date(gmt ? (/[zZ]|[+-]\d\d:?\d\d$/.test(gmt) ? gmt : `${gmt}Z`) : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function countryName(code?: string): string {
  if (!code) return 'India';
  return code.toUpperCase() === 'IN' ? 'India' : code;
}

export function fullName(a?: { first_name?: string; last_name?: string }): string | null {
  return normaliseName(`${a?.first_name ?? ''} ${a?.last_name ?? ''}`);
}

export function variationLabel(item: WooLineItem): string | null {
  if (!item.variation_id) return null;
  const parts = (item.meta_data ?? [])
    .filter((m) => !m.key.startsWith('_') && (m.display_value ?? m.value) !== undefined && typeof (m.display_value ?? m.value) !== 'object')
    .map((m) => String(m.display_value ?? m.value).replace(/<[^>]+>/g, '').trim())
    .filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** Customer contact details from an address block, normalised like every other CRM entry point. */
export function contactFromAddress(a: WooAddress | undefined, fallbackEmail?: string) {
  const phone = normalisePhone(a?.phone);
  const email = normaliseEmail(a?.email || fallbackEmail);
  const address = [a?.address_1, a?.address_2].map((s) => (s ?? '').trim()).filter(Boolean).join(', ') || null;
  return {
    fullName: fullName(a),
    mobile: phone.value,
    mobileValid: phone.valid,
    email: email.value,
    address,
    city: normaliseName(a?.city),
    state: normaliseState(a?.state),
    rawState: a?.state ?? null,
    pincode: normalisePincode(a?.postcode).value,
    country: countryName(a?.country),
  };
}

export interface MappedOrder {
  wooOrderId: number;
  number: string;
  status: string;
  currency: string;
  total: number;
  subtotal: number;
  shippingTotal: number;
  discountTotal: number;
  refundTotal: number;
  paymentMethodTitle: string | null;
  wooCustomerId: number | null;
  isGuest: boolean;
  billing: WooAddress;
  shipping: WooAddress;
  billingName: string | null;
  billingPhone: string | null;
  billingEmail: string | null;
  billingState: string | null;
  placedAt: Date;
  paidAt: Date | null;
  completedAt: Date | null;
  wooModifiedAt: Date | null;
  items: {
    wooLineId: number;
    wooProductId: number | null;
    wooVariationId: number | null;
    name: string;
    sku: string | null;
    variationLabel: string | null;
    quantity: number;
    price: number;
    total: number;
  }[];
  refunds: { wooRefundId: number; amount: number; reason: string | null; refundedAt: Date }[];
}

export function mapOrder(p: WooOrderPayload): MappedOrder {
  const billing = p.billing ?? {};
  const contact = contactFromAddress(billing);
  const placedAt = wooDate(p.date_created_gmt, p.date_created) ?? new Date();
  const modified = wooDate(p.date_modified_gmt, p.date_modified);
  const items = (p.line_items ?? []).map((li) => {
    const qty = Math.max(0, Math.round(Number(li.quantity) || 0));
    const total = money(li.total);
    return {
      wooLineId: li.id,
      wooProductId: li.product_id ? Number(li.product_id) : null,
      wooVariationId: li.variation_id ? Number(li.variation_id) : null,
      name: li.name,
      sku: li.sku || null,
      variationLabel: variationLabel(li),
      quantity: qty,
      price: li.price !== undefined && li.price !== '' ? money(li.price) : qty ? money(total / qty) : 0,
      total,
    };
  });
  const refunds = (p.refunds ?? []).map((r) => ({
    wooRefundId: r.id,
    amount: Math.abs(money(r.total)),
    reason: r.reason?.trim() || null,
    refundedAt: wooDate(r.date_created_gmt) ?? modified ?? placedAt,
  }));
  const subtotal = (p.line_items ?? []).reduce((n, li) => n + money(li.subtotal ?? li.total), 0);
  return {
    wooOrderId: p.id,
    number: String(p.number ?? p.id),
    status: p.status,
    currency: p.currency || 'INR',
    total: money(p.total),
    subtotal: money(subtotal),
    shippingTotal: money(p.shipping_total),
    discountTotal: money(p.discount_total),
    refundTotal: money(refunds.reduce((n, r) => n + r.amount, 0)),
    paymentMethodTitle: p.payment_method_title || null,
    wooCustomerId: p.customer_id ? Number(p.customer_id) : null,
    isGuest: !p.customer_id,
    billing,
    // Woo sends state codes (e.g. MH); store the full name, as for billing.
    shipping: p.shipping ? { ...p.shipping, state: normaliseState(p.shipping.state) ?? p.shipping.state } : {},
    billingName: contact.fullName,
    billingPhone: contact.mobile,
    billingEmail: contact.email,
    billingState: contact.state ?? (billing.state || null),
    placedAt,
    paidAt: wooDate(p.date_paid_gmt),
    completedAt: wooDate(p.date_completed_gmt),
    wooModifiedAt: modified,
    items,
    refunds,
  };
}

export function mapProduct(p: WooProductPayload) {
  const price = p.price !== undefined && p.price !== '' ? money(p.price) : p.regular_price ? money(p.regular_price) : null;
  return {
    wooProductId: p.id,
    name: p.name,
    sku: p.sku || null,
    type: p.type ?? null,
    status: p.status ?? null,
    priceMin: price,
    priceMax: price,
    permalink: p.permalink ?? null,
  };
}

export function variationName(v: WooVariationPayload): string {
  const label = (v.attributes ?? []).map((a) => a.option).filter(Boolean).join(', ');
  return label || v.sku || `Variation ${v.id}`;
}

/** Topics we handle, and their resource. */
export function topicResource(topic: string): 'order' | 'customer' | 'product' | 'other' {
  const r = topic.split('.')[0];
  return r === 'order' || r === 'customer' || r === 'product' ? r : 'other';
}

export const WEBHOOK_TOPICS = ['order.created', 'order.updated', 'order.deleted', 'customer.created', 'customer.updated', 'product.created', 'product.updated'] as const;
