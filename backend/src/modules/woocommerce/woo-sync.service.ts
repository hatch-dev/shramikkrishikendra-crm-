import { ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { MatchingService } from '../customers/matching.service.js';
import { CustomerStatsService } from '../customers/customer-stats.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { WooClient } from './woo-client.js';
import {
  contactFromAddress,
  fullName,
  mapOrder,
  mapProduct,
  topicResource,
  variationName,
  type WooCustomerPayload,
  type WooOrderPayload,
  type WooProductPayload,
  type WooVariationPayload,
} from './woo-mapping.js';
import { Prisma, type CustomerSource } from '../../generated/prisma/client.js';

export interface ProcessResult {
  customerId: string | null;
  note: string | null;
  orderId?: string;
  created?: boolean;
  skipped?: boolean;
}

type Contact = ReturnType<typeof contactFromAddress>;

export const REJECTED_NOTE = 'Rejected before processing';
const MAX_AUTO_ATTEMPTS = 3;

/**
 * Applies WooCommerce data to the CRM: idempotent upserts keyed on WooCommerce IDs, customer
 * linking through the matching rules, and purchase-stat recalculation. One-way only.
 */
@Injectable()
export class WooSyncService implements OnModuleInit {
  private readonly logger = new Logger('WooSync');

  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly queue: QueueService,
    private readonly matching: MatchingService,
    private readonly stats: CustomerStatsService,
    private readonly client: WooClient,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.WOO_WEBHOOKS, 'process', (d: { eventId: string; manual?: boolean }, ctx) => this.processEvent(d.eventId, { lastAttempt: ctx.attempt >= MAX_AUTO_ATTEMPTS, manual: d.manual }));
  }

  enqueue(eventId: string) {
    return this.queue.add(QUEUES.WOO_WEBHOOKS, 'process', { eventId }, { attempts: MAX_AUTO_ATTEMPTS, backoffMs: 5000 });
  }

  // ───────────── Event processing ─────────────

  /**
   * Processes one stored sync event. Failures move it to RETRYING (and rethrow so the queue retries)
   * until the last attempt, which leaves it FAILED with the reason.
   */
  async processEvent(eventId: string, opts: { lastAttempt?: boolean; manual?: boolean } = {}) {
    const ev = await this.prisma.syncEvent.findUnique({ where: { id: eventId } });
    if (!ev || ev.status === 'PROCESSED' || ev.status === 'DUPLICATE_IGNORED') return;
    if (ev.note === REJECTED_NOTE) return; // signature-rejected deliveries carry no payload and are never processed
    const attempts = ev.attempts + 1;
    try {
      const res = await this.applyTopic(ev.topic, ev.payload as Record<string, unknown>);
      await this.prisma.syncEvent.update({
        where: { id: eventId },
        data: { status: 'PROCESSED', attempts, error: null, matchedCustomerId: res.customerId, note: res.note, processedAt: new Date() },
      });
    } catch (e) {
      const message = (e as Error).message?.slice(0, 500) ?? 'Unknown error';
      const final = opts.manual || opts.lastAttempt;
      await this.prisma.syncEvent.update({ where: { id: eventId }, data: { status: final ? 'FAILED' : 'RETRYING', attempts, error: message } });
      if (!final) throw e;
      this.logger.warn(`Sync event ${ev.topic} #${ev.wooId ?? '-'} failed: ${message}`);
    }
  }

  async applyTopic(topic: string, payload: Record<string, unknown>): Promise<ProcessResult> {
    const resource = topicResource(topic);
    const action = topic.split('.')[1] ?? '';
    if (resource === 'order') {
      if (action === 'deleted') return this.markOrderDeleted(Number(payload.id));
      return this.processOrder(payload as unknown as WooOrderPayload);
    }
    if (resource === 'customer') {
      if (action === 'deleted') return { customerId: null, note: 'Deleted in WooCommerce; CRM profile kept' };
      return this.processCustomer(payload as unknown as WooCustomerPayload);
    }
    if (resource === 'product') {
      if (action === 'deleted') return this.markProductDeleted(Number(payload.id));
      return this.processProduct(payload as unknown as WooProductPayload, { fetchVariations: true });
    }
    return { customerId: null, note: `Topic ${topic} is not used by the CRM` };
  }

  // ───────────── Orders ─────────────

  async processOrder(payload: WooOrderPayload, opts: { foundBy?: string } = {}): Promise<ProcessResult> {
    if (!payload?.id) throw new Error('Order payload has no id');
    const m = mapOrder(payload);
    const existing = await this.prisma.order.findUnique({ where: { wooOrderId: m.wooOrderId }, select: { id: true, status: true, customerId: true, wooModifiedAt: true } });
    if (existing?.wooModifiedAt && m.wooModifiedAt && m.wooModifiedAt < existing.wooModifiedAt) {
      return { customerId: existing.customerId, orderId: existing.id, note: 'Older than the stored version; ignored', skipped: true };
    }

    // Customer: keep an existing (possibly manual) link; otherwise resolve through matching rules.
    let customerId = existing?.customerId ?? null;
    let note: string | null = null;
    if (!customerId) {
      const r = await this.resolveCustomer(contactFromAddress(m.billing), m.wooCustomerId, opts.foundBy ?? 'SYNC', payload.billing?.email);
      customerId = r.customerId;
      note = r.note;
    } else if (customerId) {
      await this.fillEmpty(customerId, contactFromAddress(m.billing), m.wooCustomerId);
    }

    const productIds = [...new Set(m.items.map((i) => i.wooProductId).filter((x): x is number => x !== null))];
    const variationIds = [...new Set(m.items.map((i) => i.wooVariationId).filter((x): x is number => x !== null))];
    const [products, variations] = await Promise.all([
      productIds.length ? this.prisma.product.findMany({ where: { wooProductId: { in: productIds } }, select: { id: true, wooProductId: true } }) : [],
      variationIds.length ? this.prisma.productVariation.findMany({ where: { wooVariationId: { in: variationIds } }, select: { id: true, wooVariationId: true } }) : [],
    ]);
    const pMap = new Map(products.map((p) => [p.wooProductId, p.id]));
    const vMap = new Map(variations.map((v) => [v.wooVariationId, v.id]));

    const data = {
      number: m.number,
      status: m.status,
      currency: m.currency,
      total: m.total,
      subtotal: m.subtotal,
      shippingTotal: m.shippingTotal,
      discountTotal: m.discountTotal,
      refundTotal: m.refundTotal,
      paymentMethodTitle: m.paymentMethodTitle,
      wooCustomerId: m.wooCustomerId,
      isGuest: m.isGuest,
      billing: m.billing as Prisma.InputJsonValue,
      shipping: m.shipping as Prisma.InputJsonValue,
      billingName: m.billingName,
      billingPhone: m.billingPhone,
      billingEmail: m.billingEmail,
      billingState: m.billingState,
      placedAt: m.placedAt,
      paidAt: m.paidAt,
      completedAt: m.completedAt,
      wooModifiedAt: m.wooModifiedAt,
      syncedAt: new Date(),
      customerId,
    };

    const write = () =>
      this.prisma.$transaction(async (tx) => {
        const order = await tx.order.upsert({ where: { wooOrderId: m.wooOrderId }, create: { wooOrderId: m.wooOrderId, ...data }, update: data });
        await tx.orderItem.deleteMany({ where: { orderId: order.id } });
        if (m.items.length) {
          await tx.orderItem.createMany({
            data: m.items.map((i) => ({
              orderId: order.id,
              wooLineId: i.wooLineId,
              wooProductId: i.wooProductId,
              wooVariationId: i.wooVariationId,
              productId: i.wooProductId ? (pMap.get(i.wooProductId) ?? null) : null,
              variationId: i.wooVariationId ? (vMap.get(i.wooVariationId) ?? null) : null,
              name: i.name,
              sku: i.sku,
              variationLabel: i.variationLabel,
              quantity: i.quantity,
              price: i.price,
              total: i.total,
            })),
          });
        }
        for (const r of m.refunds) {
          await tx.orderRefund.upsert({
            where: { wooRefundId: r.wooRefundId },
            create: { orderId: order.id, wooRefundId: r.wooRefundId, amount: r.amount, reason: r.reason, refundedAt: r.refundedAt },
            update: { amount: r.amount, reason: r.reason },
          });
        }
        if (!existing || existing.status !== m.status) {
          await tx.orderStatusEvent.create({ data: { orderId: order.id, status: m.status, at: existing ? (m.wooModifiedAt ?? new Date()) : (m.wooModifiedAt ?? m.placedAt), source: 'woocommerce' } });
        }
        return order;
      });

    let order;
    try {
      order = await write();
    } catch (e) {
      // Two deliveries for a new order can race on the unique WooCommerce ID; the second retries as an update.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') order = await write();
      else throw e;
    }
    await this.stats.recompute([customerId, existing?.customerId]);
    if (!customerId && !note) note = 'Unmatched order';
    return { customerId, orderId: order.id, note, created: !existing };
  }

  async markOrderDeleted(wooOrderId: number): Promise<ProcessResult> {
    const o = await this.prisma.order.findUnique({ where: { wooOrderId } });
    if (!o) return { customerId: null, note: 'Order not in CRM; nothing to do' };
    if (o.status !== 'trash') {
      await this.prisma.$transaction([
        this.prisma.order.update({ where: { id: o.id }, data: { status: 'trash', syncedAt: new Date() } }),
        this.prisma.orderStatusEvent.create({ data: { orderId: o.id, status: 'trash', source: 'woocommerce' } }),
      ]);
      await this.stats.recompute([o.customerId]);
    }
    return { customerId: o.customerId, orderId: o.id, note: 'Deleted in WooCommerce; kept for history and excluded from sales' };
  }

  /**
   * Finds or creates the CRM profile for WooCommerce contact details.
   * LINK → existing profile (empty fields filled); REVIEW → new profile + duplicate pair;
   * AMBIGUOUS → no link; no match → new profile.
   */
  async resolveCustomer(contact: Contact, wooCustomerId: number | null, foundBy: string, rawEmail?: string): Promise<{ customerId: string | null; note: string | null; ambiguous?: boolean }> {
    // Serialised: concurrent events for the same person (customer.created + order.created) must not both create a profile.
    return this.withLock('woo-customer-resolve', () => this.resolveCustomerUnlocked(contact, wooCustomerId, foundBy, rawEmail));
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 30000;
    while (!(await this.kv.lock(key, 30))) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for the customer-matching lock');
      await new Promise((r) => setTimeout(r, 25 + Math.random() * 50));
    }
    try {
      return await fn();
    } finally {
      await this.kv.unlock(key);
    }
  }

  private async resolveCustomerUnlocked(contact: Contact, wooCustomerId: number | null, foundBy: string, rawEmail?: string): Promise<{ customerId: string | null; note: string | null; ambiguous?: boolean }> {
    const match = await this.matching.find({ mobile: contact.mobile, email: contact.email ?? rawEmail, fullName: contact.fullName, pincode: contact.pincode, wooCustomerId });
    if (match?.action === 'LINK') {
      const id = await this.followMerged(match.customer.id);
      await this.fillEmpty(id, contact, wooCustomerId);
      return { customerId: id, note: `Matched on ${match.matchedOn}` };
    }
    if (match?.action === 'AMBIGUOUS') {
      return { customerId: null, note: `Two CRM profiles match this ${match.matchedOn.toLowerCase().startsWith('email') ? 'email' : 'mobile'}; automatic linking stopped.`, ambiguous: true };
    }
    const created = await this.createCustomer(contact, wooCustomerId);
    if (match?.action === 'REVIEW') {
      await this.matching.flagPair(match.customer.id, created.id, match.matchedOn, foundBy);
      return { customerId: created.id, note: `New ${wooCustomerId ? 'registered' : 'guest'} profile; possible duplicate of ${match.customer.code} sent to review` };
    }
    return { customerId: created.id, note: `New ${wooCustomerId ? 'registered' : 'guest'} profile` };
  }

  private async followMerged(id: string) {
    let current = id;
    for (let i = 0; i < 5; i++) {
      const c = await this.prisma.customer.findUnique({ where: { id: current }, select: { status: true, mergedIntoId: true } });
      if (c?.status === 'MERGED' && c.mergedIntoId) current = c.mergedIntoId;
      else break;
    }
    return current;
  }

  async createCustomer(contact: Contact, wooCustomerId: number | null, nameFallback?: string) {
    const source: CustomerSource = wooCustomerId ? 'WOO_REGISTERED' : 'WOO_GUEST';
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ v: bigint }[]>`SELECT nextval(pg_get_serial_sequence('customers', 'seq')) AS v`;
      const seq = Number(rows[0]!.v);
      return tx.customer.create({
        data: {
          seq,
          code: CustomersService.codeFor(seq),
          fullName: contact.fullName ?? nameFallback ?? contact.email ?? 'WooCommerce customer',
          mobile: contact.mobile,
          mobileValid: contact.mobileValid,
          email: contact.email,
          address: contact.address,
          city: contact.city,
          state: contact.state,
          pincode: contact.pincode,
          country: contact.country,
          source,
          wooCustomerId,
          consentStatus: 'NOT_GIVEN',
        },
      });
    });
  }

  /** CRM edits stay local: sync only fills fields that are empty in the CRM. */
  async fillEmpty(customerId: string, contact: Contact, wooCustomerId: number | null) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) return;
    const data: Prisma.CustomerUpdateInput = {};
    if (!c.mobile && contact.mobile) {
      data.mobile = contact.mobile;
      data.mobileValid = contact.mobileValid;
    }
    if (!c.email && contact.email) data.email = contact.email;
    if (!c.address && contact.address) data.address = contact.address;
    if (!c.city && contact.city) data.city = contact.city;
    if (!c.state && contact.state) data.state = contact.state;
    if (!c.pincode && contact.pincode) data.pincode = contact.pincode;
    if (!c.wooCustomerId && wooCustomerId) {
      const taken = await this.prisma.customer.findFirst({ where: { wooCustomerId, id: { not: customerId }, status: { not: 'MERGED' } }, select: { id: true } });
      if (!taken) data.wooCustomerId = wooCustomerId;
    }
    if (Object.keys(data).length) await this.prisma.customer.update({ where: { id: customerId }, data });
  }

  // ───────────── Customers ─────────────

  async processCustomer(p: WooCustomerPayload): Promise<ProcessResult> {
    if (!p?.id) throw new Error('Customer payload has no id');
    const contact = contactFromAddress(p.billing, p.email);
    if (!contact.fullName) contact.fullName = fullName(p) ?? p.username ?? null;
    if (!contact.email && p.email) contact.email = p.email.toLowerCase();
    const r = await this.resolveCustomer(contact, p.id, 'SYNC', p.email);
    if (r.ambiguous) throw new Error(r.note ?? 'Two CRM profiles match; automatic linking stopped.');
    return { customerId: r.customerId, note: r.note };
  }

  // ───────────── Products ─────────────

  async processProduct(p: WooProductPayload, opts: { fetchVariations?: boolean; variations?: WooVariationPayload[] } = {}): Promise<ProcessResult> {
    if (!p?.id) throw new Error('Product payload has no id');
    const mapped = mapProduct(p);
    const categoryIds: string[] = [];
    for (const c of p.categories ?? []) {
      const cat = await this.prisma.productCategory.upsert({
        where: { wooCategoryId: c.id },
        create: { wooCategoryId: c.id, name: c.name, slug: c.slug },
        update: { name: c.name, slug: c.slug },
      });
      categoryIds.push(cat.id);
    }
    const product = await this.prisma.product.upsert({
      where: { wooProductId: p.id },
      create: { ...mapped, deletedInWoo: p.status === 'trash', syncedAt: new Date() },
      update: { ...mapped, deletedInWoo: p.status === 'trash', syncedAt: new Date() },
    });
    await this.prisma.productCategoryLink.deleteMany({ where: { productId: product.id, categoryId: { notIn: categoryIds } } });
    await this.prisma.productCategoryLink.createMany({ data: categoryIds.map((categoryId) => ({ productId: product.id, categoryId })), skipDuplicates: true });

    let variations = opts.variations;
    if (!variations && opts.fetchVariations && p.type === 'variable' && (p.variations?.length ?? 0) > 0) {
      const cfg = await this.client.config();
      if (cfg.configured) {
        variations = [];
        await this.client.paginate<WooVariationPayload>(`products/${p.id}/variations`, {}, async (items) => {
          variations!.push(...items);
        });
      }
    }
    if (variations?.length) {
      const prices: number[] = [];
      for (const v of variations) {
        const price = v.price ? Number(v.price) : null;
        if (price !== null && Number.isFinite(price)) prices.push(price);
        await this.prisma.productVariation.upsert({
          where: { wooVariationId: v.id },
          create: { wooVariationId: v.id, productId: product.id, label: variationName(v), sku: v.sku || null, price },
          update: { productId: product.id, label: variationName(v), sku: v.sku || null, price },
        });
      }
      if (prices.length) await this.prisma.product.update({ where: { id: product.id }, data: { priceMin: Math.min(...prices), priceMax: Math.max(...prices) } });
    }
    // Link order lines that arrived before the product did.
    await this.prisma.orderItem.updateMany({ where: { wooProductId: p.id, productId: null }, data: { productId: product.id } });
    const vars = await this.prisma.productVariation.findMany({ where: { productId: product.id }, select: { id: true, wooVariationId: true } });
    for (const v of vars) await this.prisma.orderItem.updateMany({ where: { wooVariationId: v.wooVariationId, variationId: null }, data: { variationId: v.id } });
    return { customerId: null, note: `${p.name}${variations?.length ? ` · ${variations.length} variations` : ''}` };
  }

  async markProductDeleted(wooProductId: number): Promise<ProcessResult> {
    const res = await this.prisma.product.updateMany({ where: { wooProductId }, data: { deletedInWoo: true, syncedAt: new Date() } });
    return { customerId: null, note: res.count ? 'Deleted in WooCommerce; kept for order history and filters' : 'Product not in CRM; nothing to do' };
  }

  // ───────────── Manual helpers used by Orders ─────────────

  async createCustomerFromOrder(orderId: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw new NotFoundException('Order not found');
    if (o.customerId) throw new ConflictException({ message: 'This order is already linked to a customer.', code: 'ALREADY_LINKED' });
    const contact = contactFromAddress(o.billing as never);
    const match = await this.matching.find({ mobile: contact.mobile, email: contact.email, fullName: contact.fullName, pincode: contact.pincode, wooCustomerId: o.wooCustomerId });
    if (match && match.action !== 'REVIEW') {
      throw new ConflictException({
        message: `${match.customer.fullName} (${match.customer.code}) already matches this order on ${match.matchedOn.toLowerCase()}. Link the order to that customer instead.`,
        code: 'POSSIBLE_DUPLICATE',
        existing: match.customer,
      });
    }
    const c = await this.createCustomer(contact, o.wooCustomerId, o.billingName ?? `Order #${o.number}`);
    if (match) await this.matching.flagPair(match.customer.id, c.id, match.matchedOn, 'SYNC');
    await this.prisma.order.update({ where: { id: o.id }, data: { customerId: c.id } });
    await this.stats.recompute([c.id]);
    return c;
  }
}
