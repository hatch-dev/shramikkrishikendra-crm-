import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { ExportsService, type ExportSheet } from '../exports/exports.service.js';
import { csv, isoDate } from '../../common/zod.js';
import { paged } from '../../common/pagination.js';
import { Prisma } from '../../generated/prisma/client.js';
import { SOURCE_LABELS } from '../customers/customers.service.js';
import {
  ORDER_BUCKETS,
  combineMonthly,
  istEndOfDay,
  istMonthStart,
  istStartOfDay,
  monthKeys,
  netSales,
  pct,
  round2,
  type MonthOrders,
  type MonthRefunds,
} from './report-math.js';

export const reportFilters = z.object({
  from: isoDate,
  to: isoDate,
  state: csv,
  district: csv,
  category: csv,
  source: csv,
});
export type ReportFiltersInput = z.infer<typeof reportFilters>;

export interface ReportFilters {
  from: Date;
  to: Date;
  state?: string[];
  district?: string[];
  category?: string[];
  source?: string[];
}

export const REPORT_TABLES = [
  'customers.summary',
  'customers.distribution',
  'customers.orderBuckets',
  'sales.summary',
  'sales.monthly',
  'sales.byProduct',
  'sales.byState',
  'sales.byCategory',
  'sales.topCustomers',
  'campaigns.delivery',
  'campaigns.failures',
  'campaigns.activity',
] as const;
export type ReportTable = (typeof REPORT_TABLES)[number];

const TZ = Prisma.raw(`'Asia/Kolkata'`);
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/**
 * Customer, sales and campaign reports (M9). Sales use the agreed order statuses and refund rule
 * from Settings › Report rules.
 */
@Injectable()
export class ReportsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly exportsService: ExportsService,
  ) {}

  onModuleInit() {
    this.exportsService.registerSource('REPORT', (params) => this.exportSheets(params));
  }

  /** Default range: the last 12 months up to today (IST). */
  resolve(q: ReportFiltersInput): ReportFilters {
    const to = q.to ? istEndOfDay(q.to) : istEndOfDay(new Date());
    const from = q.from ? istStartOfDay(q.from) : istMonthStart(to, 11);
    if (from > to) throw new BadRequestException({ message: 'The start date must be before the end date.' });
    return { from, to, state: q.state, district: q.district, category: q.category, source: q.source };
  }

  // ── SQL fragments ──
  private categoryMatch(alias: string, category?: string[]) {
    if (!category?.length) return Prisma.empty;
    return Prisma.sql` AND EXISTS (
      SELECT 1 FROM order_items oi2
      JOIN product_category_links pcl2 ON pcl2."productId" = oi2."productId"
      JOIN product_categories pc2 ON pc2.id = pcl2."categoryId"
      WHERE oi2."orderId" = ${Prisma.raw(alias)}.id AND (pc2.name = ANY(${category}::text[]) OR pc2.id::text = ANY(${category}::text[])))`;
  }

  /** Customer filters on alias c (state, district, source; category = bought in category). */
  customerWhere(f: ReportFilters) {
    const parts: Prisma.Sql[] = [Prisma.sql`c.status = 'ACTIVE'`];
    if (f.state?.length) parts.push(Prisma.sql`c.state = ANY(${f.state}::text[])`);
    if (f.district?.length) parts.push(Prisma.sql`lower(c.district) = ANY(${f.district.map((d) => d.toLowerCase())}::text[])`);
    if (f.source?.length) parts.push(Prisma.sql`c.source::text = ANY(${f.source}::text[])`);
    if (f.category?.length) {
      parts.push(Prisma.sql`EXISTS (
        SELECT 1 FROM orders o3 JOIN order_items oi3 ON oi3."orderId" = o3.id
        JOIN product_category_links pcl3 ON pcl3."productId" = oi3."productId"
        JOIN product_categories pc3 ON pc3.id = pcl3."categoryId"
        WHERE o3."customerId" = c.id AND (pc3.name = ANY(${f.category}::text[]) OR pc3.id::text = ANY(${f.category}::text[])))`);
    }
    return Prisma.join(parts, ' AND ');
  }

  /** Order filters on alias o joined (LEFT) to customers c. Does not include the date filter. */
  async orderWhere(f: ReportFilters) {
    const { salesStatuses } = await this.settings.get('reports');
    const parts: Prisma.Sql[] = [Prisma.sql`o.status = ANY(${salesStatuses}::text[])`];
    if (f.state?.length) parts.push(Prisma.sql`coalesce(c.state, o."billingState") = ANY(${f.state}::text[])`);
    if (f.district?.length) parts.push(Prisma.sql`lower(c.district) = ANY(${f.district.map((d) => d.toLowerCase())}::text[])`);
    if (f.source?.length) parts.push(Prisma.sql`c.source::text = ANY(${f.source}::text[])`);
    return Prisma.sql`${Prisma.join(parts, ' AND ')}${this.categoryMatch('o', f.category)}`;
  }

  // ── Sales building blocks (also used by the dashboard) ──
  async salesTotals(f: ReportFilters) {
    const rules = await this.settings.get('reports');
    const where = await this.orderWhere(f);
    const [o] = await this.prisma.$queryRaw<{ orders: number; gross: unknown; refunded: unknown }[]>`
      SELECT count(*)::int AS orders, coalesce(sum(o.total), 0) AS gross, coalesce(sum(o."refundTotal"), 0) AS refunded
      FROM orders o LEFT JOIN customers c ON c.id = o."customerId"
      WHERE ${where} AND o."placedAt" BETWEEN ${f.from} AND ${f.to}`;
    const [r] = await this.prisma.$queryRaw<{ refunds: unknown }[]>`
      SELECT coalesce(sum(r.amount), 0) AS refunds
      FROM order_refunds r JOIN orders o ON o.id = r."orderId" LEFT JOIN customers c ON c.id = o."customerId"
      WHERE ${where} AND r."refundedAt" BETWEEN ${f.from} AND ${f.to}`;
    const orders = n(o?.orders);
    const salesValue = netSales(n(o?.gross), n(o?.refunded), n(r?.refunds), rules.refundMode);
    return { orders, salesValue, aov: orders ? Math.round(salesValue / orders) : 0, refundMode: rules.refundMode, salesStatuses: rules.salesStatuses };
  }

  async monthly(f: ReportFilters) {
    const rules = await this.settings.get('reports');
    const where = await this.orderWhere(f);
    const orders = await this.prisma.$queryRaw<{ month: string; orders: number; gross: unknown; refunded: unknown }[]>`
      SELECT to_char(o."placedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}, 'YYYY-MM') AS month,
        count(*)::int AS orders, coalesce(sum(o.total), 0) AS gross, coalesce(sum(o."refundTotal"), 0) AS refunded
      FROM orders o LEFT JOIN customers c ON c.id = o."customerId"
      WHERE ${where} AND o."placedAt" BETWEEN ${f.from} AND ${f.to}
      GROUP BY 1`;
    const refunds = await this.prisma.$queryRaw<{ month: string; refunds: unknown }[]>`
      SELECT to_char(r."refundedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}, 'YYYY-MM') AS month, coalesce(sum(r.amount), 0) AS refunds
      FROM order_refunds r JOIN orders o ON o.id = r."orderId" LEFT JOIN customers c ON c.id = o."customerId"
      WHERE ${where} AND r."refundedAt" BETWEEN ${f.from} AND ${f.to}
      GROUP BY 1`;
    const mo: MonthOrders[] = orders.map((r) => ({ month: r.month, orders: n(r.orders), gross: n(r.gross), refundedOnThese: n(r.refunded) }));
    const mr: MonthRefunds[] = refunds.map((r) => ({ month: r.month, refunds: n(r.refunds) }));
    return combineMonthly(monthKeys(f.from, f.to), mo, mr, rules.refundMode);
  }

  async byProduct(f: ReportFilters, limit = 50) {
    const where = await this.orderWhere(f);
    const catFilter = f.category?.length
      ? Prisma.sql` AND EXISTS (SELECT 1 FROM product_category_links pclx JOIN product_categories pcx ON pcx.id = pclx."categoryId" WHERE pclx."productId" = oi."productId" AND (pcx.name = ANY(${f.category}::text[]) OR pcx.id::text = ANY(${f.category}::text[])))`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ productId: string | null; name: string; category: string | null; variations: number; orders: number; units: number; sales: unknown }[]>`
      SELECT oi."productId" AS "productId",
        coalesce(max(p.name), max(oi.name)) AS name,
        (SELECT pc.name FROM product_category_links pcl JOIN product_categories pc ON pc.id = pcl."categoryId" WHERE pcl."productId" = oi."productId" ORDER BY pc.name LIMIT 1) AS category,
        (SELECT count(*)::int FROM product_variations pv WHERE pv."productId" = oi."productId") AS variations,
        count(DISTINCT o.id)::int AS orders, coalesce(sum(oi.quantity), 0)::int AS units, coalesce(sum(oi.total), 0) AS sales
      FROM order_items oi JOIN orders o ON o.id = oi."orderId" LEFT JOIN customers c ON c.id = o."customerId" LEFT JOIN products p ON p.id = oi."productId"
      WHERE ${where} AND o."placedAt" BETWEEN ${f.from} AND ${f.to}${catFilter}
      GROUP BY oi."productId", CASE WHEN oi."productId" IS NULL THEN oi.name END
      ORDER BY sales DESC
      LIMIT ${limit}`;
    return rows.map((r) => ({ productId: r.productId, name: r.name, category: r.category, variations: n(r.variations), orders: n(r.orders), units: n(r.units), sales: round2(n(r.sales)) }));
  }

  async byState(f: ReportFilters) {
    const where = await this.orderWhere(f);
    const rows = await this.prisma.$queryRaw<{ state: string; orders: number; sales: unknown }[]>`
      SELECT coalesce(c.state, o."billingState", 'Unknown') AS state, count(*)::int AS orders, coalesce(sum(o.total - o."refundTotal"), 0) AS sales
      FROM orders o LEFT JOIN customers c ON c.id = o."customerId"
      WHERE ${where} AND o."placedAt" BETWEEN ${f.from} AND ${f.to}
      GROUP BY 1 ORDER BY sales DESC`;
    return rows.map((r) => ({ state: r.state, orders: n(r.orders), sales: round2(n(r.sales)), aov: n(r.orders) ? Math.round(n(r.sales) / n(r.orders)) : 0 }));
  }

  async byCategory(f: ReportFilters) {
    const where = await this.orderWhere(f);
    const rows = await this.prisma.$queryRaw<{ category: string; orders: number; units: number; sales: unknown }[]>`
      SELECT coalesce(pc.name, 'Uncategorised') AS category, count(DISTINCT o.id)::int AS orders, coalesce(sum(oi.quantity), 0)::int AS units, coalesce(sum(oi.total), 0) AS sales
      FROM order_items oi JOIN orders o ON o.id = oi."orderId" LEFT JOIN customers c ON c.id = o."customerId"
      LEFT JOIN LATERAL (
        SELECT pc0.name, pc0.id FROM product_category_links pcl0 JOIN product_categories pc0 ON pc0.id = pcl0."categoryId"
        WHERE pcl0."productId" = oi."productId" ORDER BY pc0.name LIMIT 1
      ) pc ON true
      WHERE ${where} AND o."placedAt" BETWEEN ${f.from} AND ${f.to}
        ${f.category?.length ? Prisma.sql`AND (pc.name = ANY(${f.category}::text[]) OR pc.id::text = ANY(${f.category}::text[]))` : Prisma.empty}
      GROUP BY 1 ORDER BY sales DESC`;
    const total = rows.reduce((s, r) => s + n(r.sales), 0);
    return rows.map((r) => ({ category: r.category, orders: n(r.orders), units: n(r.units), sales: round2(n(r.sales)), share: pct(n(r.sales), total, 0) }));
  }

  async topCustomers(f: ReportFilters, limit = 20) {
    const rows = await this.prisma.$queryRaw<{ id: string; code: string; fullName: string; state: string | null; district: string | null; orders: number; spend: unknown; lastOrderAt: Date | null }[]>`
      SELECT c.id, c.code, c."fullName", c.state, c.district, c."orderCount" AS orders, c."totalSpend" AS spend, c."lastOrderAt"
      FROM customers c WHERE ${this.customerWhere(f)} AND c."orderCount" > 0
      ORDER BY c."totalSpend" DESC, c.seq ASC LIMIT ${limit}`;
    return rows.map((r) => ({ id: r.id, code: r.code, fullName: r.fullName, state: r.state, district: r.district, orders: n(r.orders), lifetimeSpend: round2(n(r.spend)), lastOrderAt: r.lastOrderAt }));
  }

  // ── Report endpoints ──
  async customerReport(q: ReportFiltersInput & { page?: number; pageSize?: number }) {
    const f = this.resolve(q);
    const rules = await this.settings.get('reports');
    const cutoff = new Date(Date.now() - rules.inactiveDays * 86400000);
    const where = this.customerWhere(f);
    const [k] = await this.prisma.$queryRaw<{ total: number; new: number; repeat: number; inactive: number; high: number }[]>`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE c."firstOrderAt" BETWEEN ${f.from} AND ${f.to})::int AS new,
        count(*) FILTER (WHERE c."orderCount" >= 2)::int AS repeat,
        count(*) FILTER (WHERE coalesce(c."lastOrderAt", c."createdAt") < ${cutoff})::int AS inactive,
        count(*) FILTER (WHERE c."totalSpend" >= ${rules.highValueThreshold})::int AS high
      FROM customers c WHERE ${where}`;
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const distribution = await this.distribution(f, cutoff, page, pageSize);
    const buckets = await this.orderBuckets(f);
    return {
      filters: f,
      rules: { inactiveDays: rules.inactiveDays, highValueThreshold: rules.highValueThreshold, newDefinition: 'First order in the selected period' },
      kpis: { totalCustomers: n(k?.total), newCustomers: n(k?.new), repeatCustomers: n(k?.repeat), inactiveCustomers: n(k?.inactive), highValueCustomers: n(k?.high) },
      distribution,
      orderBuckets: buckets,
    };
  }

  async distribution(f: ReportFilters, cutoff: Date, page: number, pageSize: number) {
    const where = this.customerWhere(f);
    const [{ total } = { total: 0 }] = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM (SELECT 1 FROM customers c WHERE ${where} GROUP BY c.state, c.district) g`;
    const rows = await this.prisma.$queryRaw<{ state: string | null; district: string | null; customers: number; new: number; repeat: number; inactive: number }[]>`
      SELECT c.state, c.district, count(*)::int AS customers,
        count(*) FILTER (WHERE c."firstOrderAt" BETWEEN ${f.from} AND ${f.to})::int AS new,
        count(*) FILTER (WHERE c."orderCount" >= 2)::int AS repeat,
        count(*) FILTER (WHERE coalesce(c."lastOrderAt", c."createdAt") < ${cutoff})::int AS inactive
      FROM customers c WHERE ${where}
      GROUP BY c.state, c.district
      ORDER BY customers DESC, c.state NULLS LAST, c.district NULLS LAST
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    return paged(
      rows.map((r) => ({ state: r.state ?? 'Unknown', district: r.district ?? 'Unknown', customers: n(r.customers), new: n(r.new), repeat: n(r.repeat), inactive: n(r.inactive) })),
      n(total),
      page,
      pageSize,
    );
  }

  async orderBuckets(f: ReportFilters) {
    const rows = await this.prisma.$queryRaw<{ b1: number; b2: number; b4: number; b10: number }[]>`
      SELECT count(*) FILTER (WHERE c."orderCount" = 1)::int AS b1,
        count(*) FILTER (WHERE c."orderCount" BETWEEN 2 AND 3)::int AS b2,
        count(*) FILTER (WHERE c."orderCount" BETWEEN 4 AND 9)::int AS b4,
        count(*) FILTER (WHERE c."orderCount" >= 10)::int AS b10
      FROM customers c WHERE ${this.customerWhere(f)}`;
    const r = rows[0];
    const vals = [n(r?.b1), n(r?.b2), n(r?.b4), n(r?.b10)];
    return ORDER_BUCKETS.map((b, i) => ({ key: b.key, label: b.label, customers: vals[i]! }));
  }

  async salesReport(q: ReportFiltersInput) {
    const f = this.resolve(q);
    const [totals, monthly, products, states, categories, top, avg] = await Promise.all([
      this.salesTotals(f),
      this.monthly(f),
      this.byProduct(f),
      this.byState(f),
      this.byCategory(f),
      this.topCustomers(f),
      this.prisma.$queryRaw<{ avg: unknown }[]>`SELECT coalesce(avg(c."totalSpend"), 0) AS avg FROM customers c WHERE ${this.customerWhere(f)} AND c."orderCount" > 0`,
    ]);
    return {
      filters: f,
      rules: { salesStatuses: totals.salesStatuses, refundMode: totals.refundMode },
      kpis: { salesValue: totals.salesValue, orders: totals.orders, averageOrderValue: totals.aov, averageLifetimeSpend: Math.round(n(avg[0]?.avg)) },
      monthly,
      byProduct: products,
      byState: states,
      byCategory: categories,
      topCustomers: top,
    };
  }

  async campaignReport(q: ReportFiltersInput) {
    const f = this.resolve(q);
    const campaigns = await this.prisma.$queryRaw<
      { id: string; name: string; status: string; sentOn: Date | null; audience: number; submitted: number; delivered: number; read: number; failed: number; rejected: number }[]
    >`
      SELECT cp.id, cp.name, cp.status::text AS status, coalesce(cp."startedAt", cp."approvedAt", cp."createdAt") AS "sentOn",
        count(r.id)::int AS audience,
        count(r.id) FILTER (WHERE r.status NOT IN ('QUEUED', 'CANCELLED'))::int AS submitted,
        count(r.id) FILTER (WHERE r.status IN ('DELIVERED', 'READ'))::int AS delivered,
        count(r.id) FILTER (WHERE r.status = 'READ')::int AS read,
        count(r.id) FILTER (WHERE r.status = 'FAILED')::int AS failed,
        count(r.id) FILTER (WHERE r.status = 'REJECTED')::int AS rejected
      FROM campaigns cp JOIN campaign_recipients r ON r."campaignId" = cp.id
      WHERE coalesce(cp."startedAt", cp."createdAt") BETWEEN ${f.from} AND ${f.to}
      GROUP BY cp.id ORDER BY "sentOn" DESC`;
    const reasons = await this.prisma.$queryRaw<{ reason: string; count: number }[]>`
      SELECT coalesce(r."failureReason", 'Unknown') AS reason, count(*)::int AS count
      FROM campaign_recipients r JOIN campaigns cp ON cp.id = r."campaignId"
      WHERE r.status IN ('FAILED', 'REJECTED') AND coalesce(cp."startedAt", cp."createdAt") BETWEEN ${f.from} AND ${f.to}
      GROUP BY 1 ORDER BY count DESC LIMIT 20`;
    const daily = await this.prisma.$queryRaw<{ day: string; delivered: number }[]>`
      SELECT to_char(m."receivedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day, count(DISTINCT m."providerMessageId")::int AS delivered
      FROM message_events m
      WHERE lower(m.status) = 'delivered' AND m."receivedAt" BETWEEN ${f.from} AND ${f.to}
      GROUP BY 1 ORDER BY 1`;
    const byDay = new Map(daily.map((d) => [d.day, n(d.delivered)]));
    const days: { date: string; delivered: number }[] = [];
    const spanDays = Math.min(400, Math.ceil((f.to.getTime() - f.from.getTime()) / 86400000));
    for (let i = 0; i <= spanDays; i++) {
      const d = new Date(f.from.getTime() + i * 86400000 + 330 * 60000).toISOString().slice(0, 10);
      if (d > new Date(f.to.getTime() + 330 * 60000).toISOString().slice(0, 10)) break;
      days.push({ date: d, delivered: byDay.get(d) ?? 0 });
    }
    const totals = campaigns.reduce(
      (t, c) => ({ audience: t.audience + n(c.audience), delivered: t.delivered + n(c.delivered), read: t.read + n(c.read), failed: t.failed + n(c.failed), rejected: t.rejected + n(c.rejected) }),
      { audience: 0, delivered: 0, read: 0, failed: 0, rejected: 0 },
    );
    return {
      filters: f,
      kpis: { campaigns: campaigns.length, ...totals, deliveryRate: totals.audience ? pct(totals.delivered, totals.audience) : null, readRate: totals.audience ? pct(totals.read, totals.audience) : null },
      delivery: campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        sentOn: c.sentOn,
        audience: n(c.audience),
        submitted: n(c.submitted),
        delivered: n(c.delivered),
        deliveredPct: pct(n(c.delivered), n(c.audience)),
        read: n(c.read),
        readPct: pct(n(c.read), n(c.audience)),
        failed: n(c.failed),
        rejected: n(c.rejected),
      })),
      failureReasons: reasons.map((r) => ({ reason: r.reason, count: n(r.count) })),
      activity: days,
      note: 'Read counts depend on recipients’ read-receipt settings. Activity by date counts delivery receipts from the WhatsApp provider.',
    };
  }

  // ── Export ──
  async exportSheets(params: Record<string, unknown>): Promise<ExportSheet[]> {
    const report = String(params.report ?? 'all');
    const f = this.resolve(reportFilters.parse(params.filters ?? {}));
    const filtersText = describe(f);
    const tables: ReportTable[] = report === 'all' ? [...REPORT_TABLES] : [report as ReportTable];
    if (!tables.every((t) => (REPORT_TABLES as readonly string[]).includes(t))) throw new Error(`Unknown report ${report}`);
    const rules = await this.settings.get('reports');
    const cutoff = new Date(Date.now() - rules.inactiveDays * 86400000);
    const sheets: ExportSheet[] = [];
    let custSummary: Awaited<ReturnType<ReportsService['customerReport']>> | undefined;
    let sales: Awaited<ReturnType<ReportsService['salesReport']>> | undefined;
    let camp: Awaited<ReturnType<ReportsService['campaignReport']>> | undefined;
    const q = { from: f.from, to: f.to, state: f.state, district: f.district, category: f.category, source: f.source };
    const getCust = async () => (custSummary ??= await this.customerReport({ ...q, page: 1, pageSize: 1 }));
    const getSales = async () => (sales ??= await this.salesReport(q));
    const getCamp = async () => (camp ??= await this.campaignReport(q));
    for (const t of tables) {
      switch (t) {
        case 'customers.summary': {
          const r = await getCust();
          sheets.push({
            name: 'Customer summary',
            columns: [{ key: 'metric', header: 'Metric', width: 34 }, { key: 'value', header: 'Value', width: 18 }],
            rows: [
              { metric: 'Filters', value: filtersText },
              { metric: 'New customers (first order in period)', value: r.kpis.newCustomers },
              { metric: 'Repeat customers (2+ orders)', value: r.kpis.repeatCustomers },
              { metric: `Inactive (no order in ${rules.inactiveDays} days)`, value: r.kpis.inactiveCustomers },
              { metric: `High-value (lifetime spend ≥ ₹${rules.highValueThreshold})`, value: r.kpis.highValueCustomers },
            ],
          });
          break;
        }
        case 'customers.distribution': {
          const all = await this.distribution(f, cutoff, 1, 100000);
          sheets.push({ name: 'State and district', columns: cols(['state', 'State'], ['district', 'District'], ['customers', 'Customers'], ['new', 'New'], ['repeat', 'Repeat'], ['inactive', 'Inactive']), rows: all.items });
          break;
        }
        case 'customers.orderBuckets':
          sheets.push({ name: 'Customers by order count', columns: cols(['label', 'Orders'], ['customers', 'Customers']), rows: await this.orderBuckets(f) });
          break;
        case 'sales.summary': {
          const s = await getSales();
          sheets.push({
            name: 'Sales summary',
            columns: [{ key: 'metric', header: 'Metric', width: 34 }, { key: 'value', header: 'Value', width: 24 }],
            rows: [
              { metric: 'Filters', value: filtersText },
              { metric: 'Statuses counted as sales', value: s.rules.salesStatuses.join(', ') },
              { metric: 'Refund rule', value: s.rules.refundMode === 'REFUND_MONTH' ? 'Deducted in the month of the refund' : 'Deducted from the original order month' },
              { metric: 'Sales value (₹)', value: s.kpis.salesValue },
              { metric: 'Orders', value: s.kpis.orders },
              { metric: 'Average order value (₹)', value: s.kpis.averageOrderValue },
              { metric: 'Average lifetime spend (₹)', value: s.kpis.averageLifetimeSpend },
            ],
          });
          break;
        }
        case 'sales.monthly':
          sheets.push({ name: 'Monthly sales', columns: cols(['month', 'Month'], ['orders', 'Orders'], ['sales', 'Sales (₹)']), rows: (await getSales()).monthly });
          break;
        case 'sales.byProduct':
          sheets.push({ name: 'By product', columns: cols(['name', 'Product'], ['category', 'Category'], ['orders', 'Orders'], ['units', 'Units'], ['sales', 'Sales (₹)']), rows: await this.byProduct(f, 100000) });
          break;
        case 'sales.byState':
          sheets.push({ name: 'By state', columns: cols(['state', 'State'], ['orders', 'Orders'], ['sales', 'Sales (₹)'], ['aov', 'AOV (₹)']), rows: (await getSales()).byState });
          break;
        case 'sales.byCategory':
          sheets.push({ name: 'By category', columns: cols(['category', 'Category'], ['orders', 'Orders'], ['units', 'Units'], ['sales', 'Sales (₹)'], ['share', 'Share (%)']), rows: (await getSales()).byCategory });
          break;
        case 'sales.topCustomers':
          sheets.push({
            name: 'Customer lifetime spend',
            columns: cols(['code', 'Customer ID'], ['fullName', 'Customer'], ['state', 'State'], ['orders', 'Orders'], ['lifetimeSpend', 'Lifetime spend (₹)'], ['lastOrderAt', 'Last purchase']),
            rows: (await this.topCustomers(f, 100000)).map((r) => ({ ...r, lastOrderAt: r.lastOrderAt ? istDate(r.lastOrderAt) : '' })),
          });
          break;
        case 'campaigns.delivery':
          sheets.push({
            name: 'Campaign delivery',
            columns: cols(['name', 'Campaign'], ['sentOn', 'Sent on'], ['audience', 'Audience'], ['delivered', 'Delivered'], ['deliveredPct', 'Delivered (%)'], ['read', 'Read'], ['readPct', 'Read (%)'], ['failed', 'Failed'], ['rejected', 'Rejected']),
            rows: (await getCamp()).delivery.map((d) => ({ ...d, sentOn: d.sentOn ? istDate(new Date(d.sentOn)) : '' })),
          });
          break;
        case 'campaigns.failures':
          sheets.push({ name: 'Failure reasons', columns: cols(['reason', 'Reason'], ['count', 'Messages']), rows: (await getCamp()).failureReasons });
          break;
        case 'campaigns.activity':
          sheets.push({ name: 'Activity by date', columns: cols(['date', 'Date'], ['delivered', 'Delivered']), rows: (await getCamp()).activity });
          break;
      }
    }
    return sheets;
  }
}

function cols(...defs: [string, string][]) {
  return defs.map(([key, header]) => ({ key, header, width: Math.max(14, header.length + 6) }));
}

export function describe(f: ReportFilters) {
  const parts = [`${istDate(f.from)} to ${istDate(f.to)}`];
  if (f.state?.length) parts.push(`State: ${f.state.join(', ')}`);
  if (f.district?.length) parts.push(`District: ${f.district.join(', ')}`);
  if (f.category?.length) parts.push(`Category: ${f.category.join(', ')}`);
  if (f.source?.length) parts.push(`Source: ${f.source.map((s) => SOURCE_LABELS[s] ?? s).join(', ')}`);
  return parts.join(' · ');
}

/** YYYY-MM-DD of an instant in India time. */
function istDate(d: Date): string {
  return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
}
