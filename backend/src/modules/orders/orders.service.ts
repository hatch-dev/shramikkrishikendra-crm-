import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { CustomerStatsService } from '../customers/customer-stats.service.js';
import { WooSyncService } from '../woocommerce/woo-sync.service.js';
import { ORDER_STATUS_LABELS } from '../woocommerce/woo-mapping.js';
import { csv, isoDate, pageQuery } from '../../common/zod.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile } from '../../common/normalise.js';
import type { Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';

export const orderListQuery = z.object({
  ...pageQuery,
  q: z.string().trim().optional(),
  status: csv,
  state: csv,
  productId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  from: isoDate,
  to: isoDate,
  minTotal: z.coerce.number().min(0).optional(),
  maxTotal: z.coerce.number().min(0).optional(),
  unmatched: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  sort: z.enum(['placedAt', 'total', 'number']).default('placedAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});
export type OrderListQuery = z.infer<typeof orderListQuery>;

/** Read-only mirror of WooCommerce orders. WooCommerce stays the source of truth for orders and payments. */
@Injectable()
export class OrdersService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly exportsService: ExportsService,
    private readonly stats: CustomerStatsService,
    private readonly sync: WooSyncService,
  ) {}

  onModuleInit() {
    this.exportsService.registerSource('ORDERS', async (params) => {
      const q = orderListQuery.parse({ ...((params.filters as object) ?? {}), page: 1, pageSize: 200 });
      const where = this.where(q);
      const rows: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      for (;;) {
        const batch = await this.prisma.order.findMany({
          where,
          orderBy: { id: 'asc' },
          take: 2000,
          ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
          include: { customer: { select: { code: true, fullName: true } }, items: { select: { name: true, quantity: true, variationLabel: true } } },
        });
        if (!batch.length) break;
        for (const o of batch) {
          rows.push({
            number: o.number,
            date: o.placedAt.toISOString().slice(0, 10),
            customerCode: o.customer?.code ?? '',
            customer: o.customer?.fullName ?? o.billingName ?? '',
            guest: o.isGuest ? 'Yes' : 'No',
            mobile: o.billingPhone,
            state: o.billingState,
            products: o.items.map((i) => `${i.name}${i.variationLabel ? ` (${i.variationLabel})` : ''} × ${i.quantity}`).join('; '),
            units: o.items.reduce((n, i) => n + i.quantity, 0),
            total: Number(o.total),
            refunds: Number(o.refundTotal),
            status: ORDER_STATUS_LABELS[o.status] ?? o.status,
            payment: o.paymentMethodTitle,
          });
        }
        cursor = batch[batch.length - 1]!.id;
      }
      rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      return [
        {
          name: 'Orders',
          columns: [
            { key: 'number', header: 'Order' },
            { key: 'date', header: 'Date' },
            { key: 'customerCode', header: 'Customer ID' },
            { key: 'customer', header: 'Customer', width: 24 },
            { key: 'guest', header: 'Guest' },
            { key: 'mobile', header: 'Mobile', width: 16 },
            { key: 'state', header: 'State' },
            { key: 'products', header: 'Products', width: 50 },
            { key: 'units', header: 'Units' },
            { key: 'total', header: 'Total (₹)' },
            { key: 'refunds', header: 'Refunded (₹)' },
            { key: 'status', header: 'Status' },
            { key: 'payment', header: 'Payment', width: 20 },
          ],
          rows,
        },
      ];
    });
  }

  where(q: OrderListQuery): Prisma.OrderWhereInput {
    const and: Prisma.OrderWhereInput[] = [];
    if (q.q) {
      const term = q.q.replace(/^#/, '');
      const digits = term.replace(/\D/g, '');
      const or: Prisma.OrderWhereInput[] = [
        { number: { equals: term } },
        { billingName: { contains: term, mode: 'insensitive' } },
        { billingEmail: { contains: term, mode: 'insensitive' } },
        { customer: { fullName: { contains: term, mode: 'insensitive' } } },
      ];
      if (/^\d+$/.test(term) && term.length <= 9) or.push({ wooOrderId: Number(term) });
      if (digits.length >= 4) or.push({ billingPhone: { contains: digits.length > 10 ? digits.slice(-10) : digits } });
      and.push({ OR: or });
    }
    if (q.status?.length) and.push({ status: { in: q.status } });
    if (q.state?.length) and.push({ billingState: { in: q.state } });
    if (q.productId) and.push({ items: { some: { productId: q.productId } } });
    if (q.customerId) and.push({ customerId: q.customerId });
    if (q.from) and.push({ placedAt: { gte: q.from } });
    if (q.to) and.push({ placedAt: { lte: new Date(q.to.getTime() + 86399999) } });
    if (q.minTotal !== undefined) and.push({ total: { gte: q.minTotal } });
    if (q.maxTotal !== undefined) and.push({ total: { lte: q.maxTotal } });
    if (q.unmatched) and.push({ customerId: null });
    return { AND: and };
  }

  async list(q: OrderListQuery) {
    const where = this.where(q);
    const orderBy: Prisma.OrderOrderByWithRelationInput[] =
      q.sort === 'total' ? [{ total: q.dir }] : q.sort === 'number' ? [{ wooOrderId: q.dir }] : [{ placedAt: q.dir }];
    orderBy.push({ wooOrderId: 'desc' });
    const [items, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy,
        ...skipTake(q.page, q.pageSize),
        include: { customer: { select: { id: true, fullName: true, code: true } }, items: { select: { quantity: true } } },
      }),
      this.prisma.order.count({ where }),
    ]);
    return paged(
      items.map((o) => ({
        id: o.id,
        wooOrderId: o.wooOrderId,
        number: o.number,
        placedAt: o.placedAt,
        customer: o.customer,
        billingName: o.billingName,
        isGuest: o.isGuest,
        state: o.billingState,
        itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
        lineCount: o.items.length,
        total: o.total,
        refundTotal: o.refundTotal,
        status: o.status,
        statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
        syncedAt: o.syncedAt,
        syncState: o.customerId ? 'SYNCED' : 'UNMATCHED',
      })),
      total,
      q.page,
      q.pageSize,
    );
  }

  async facets() {
    const [statuses, states, unmatched, range] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], _count: true, orderBy: { status: 'asc' } }),
      this.prisma.order.groupBy({ by: ['billingState'], _count: true, where: { billingState: { not: null } }, orderBy: { billingState: 'asc' } }),
      this.prisma.order.count({ where: { customerId: null } }),
      this.prisma.order.aggregate({ _min: { placedAt: true, total: true }, _max: { placedAt: true, total: true } }),
    ]);
    const known = Object.keys(ORDER_STATUS_LABELS).filter((s) => !['checkout-draft', 'trash'].includes(s));
    const counts = new Map(statuses.map((s) => [s.status, s._count]));
    const allStatuses = [...new Set([...known, ...statuses.map((s) => s.status)])];
    return {
      statuses: allStatuses.map((s) => ({ value: s, label: ORDER_STATUS_LABELS[s] ?? s, count: counts.get(s) ?? 0 })),
      states: states.map((s) => ({ value: s.billingState!, count: s._count })),
      unmatched,
      range: { from: range._min.placedAt, to: range._max.placedAt, minTotal: range._min.total, maxTotal: range._max.total },
    };
  }

  async get(id: string) {
    const o = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, code: true, fullName: true, mobile: true, status: true } },
        items: { include: { product: { select: { id: true, name: true, sku: true } }, variation: { select: { id: true, label: true } } }, orderBy: { wooLineId: 'asc' } },
        statusHistory: { orderBy: { at: 'asc' } },
        refunds: { orderBy: { refundedAt: 'asc' } },
      },
    });
    if (!o) throw new NotFoundException('Order not found');
    const [rules, woo] = await Promise.all([this.settings.get('reports'), this.settings.get('woocommerce')]);
    const countedAsSale = rules.salesStatuses.includes(o.status);
    const billing = o.billing as Record<string, string>;
    const shipping = o.shipping as Record<string, string>;
    const addrKey = (a: Record<string, string>) => ['first_name', 'last_name', 'address_1', 'address_2', 'city', 'state', 'postcode'].map((k) => (a?.[k] ?? '').trim().toLowerCase()).join('|');
    const shippingEmpty = !shipping || !['address_1', 'city', 'postcode'].some((k) => (shipping[k] ?? '').trim());
    return {
      id: o.id,
      wooOrderId: o.wooOrderId,
      number: o.number,
      status: o.status,
      statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
      currency: o.currency,
      placedAt: o.placedAt,
      paidAt: o.paidAt,
      completedAt: o.completedAt,
      wooModifiedAt: o.wooModifiedAt,
      syncedAt: o.syncedAt,
      total: o.total,
      subtotal: o.subtotal,
      shippingTotal: o.shippingTotal,
      discountTotal: o.discountTotal,
      refundTotal: o.refundTotal,
      paymentMethodTitle: o.paymentMethodTitle,
      isGuest: o.isGuest,
      wooCustomerId: o.wooCustomerId,
      customer: o.customer,
      billingName: o.billingName,
      billingPhone: o.billingPhone,
      billingPhoneDisplay: formatMobile(o.billingPhone),
      billingEmail: o.billingEmail,
      billingState: o.billingState,
      billing,
      shipping,
      shippingSameAsBilling: shippingEmpty || addrKey(billing) === addrKey(shipping),
      items: o.items.map((i) => ({
        id: i.id,
        name: i.name,
        sku: i.sku,
        product: i.product,
        variationLabel: i.variation?.label ?? i.variationLabel,
        wooProductId: i.wooProductId,
        wooVariationId: i.wooVariationId,
        quantity: i.quantity,
        price: i.price,
        total: i.total,
      })),
      statusHistory: o.statusHistory.map((s) => ({ status: s.status, label: ORDER_STATUS_LABELS[s.status] ?? s.status, at: s.at, source: s.source })),
      refunds: o.refunds.map((r) => ({ id: r.id, wooRefundId: r.wooRefundId, amount: r.amount, reason: r.reason, refundedAt: r.refundedAt })),
      salesTreatment: {
        countedAsSale,
        salesStatuses: rules.salesStatuses,
        refundMode: rules.refundMode,
        text: !countedAsSale
          ? `Excluded from sales reports: status “${ORDER_STATUS_LABELS[o.status] ?? o.status}” is not counted as a sale under the current report rules.`
          : Number(o.refundTotal) > 0
            ? `Refunds are deducted from sales in ${rules.refundMode === 'REFUND_MONTH' ? 'the month of the refund' : 'the original order’s month'} under the current refund rule.`
            : 'Counted in sales reports.',
      },
      wooAdminUrl: woo.storeUrl ? `${woo.storeUrl.replace(/\/+$/, '')}/wp-admin/post.php?post=${o.wooOrderId}&action=edit` : null,
    };
  }

  async link(id: string, customerId: string, actor: Actor) {
    const o = await this.prisma.order.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Order not found');
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c || c.status === 'MERGED') throw new BadRequestException('Choose an existing customer profile.');
    await this.prisma.order.update({ where: { id }, data: { customerId } });
    await this.stats.recompute([customerId, o.customerId]);
    await this.audit.log(actor, {
      action: 'Order linked to customer',
      module: 'Orders',
      recordType: 'Order',
      recordId: id,
      recordLabel: `#${o.number}`,
      details: `Linked to ${c.code} ${c.fullName}`,
      before: { customerId: o.customerId },
      after: { customerId },
    });
    return this.get(id);
  }

  async createCustomer(id: string, actor: Actor) {
    const c = await this.sync.createCustomerFromOrder(id);
    const o = await this.prisma.order.findUniqueOrThrow({ where: { id } });
    await this.audit.log(actor, { action: 'Customer created', module: 'Orders', recordType: 'Customer', recordId: c.id, recordLabel: `${c.code} ${c.fullName}`, details: `From unmatched order #${o.number}` });
    return { customer: { id: c.id, code: c.code, fullName: c.fullName }, order: await this.get(id) };
  }
}
