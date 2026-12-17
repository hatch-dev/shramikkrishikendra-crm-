import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { ReportsService, type ReportFilters } from '../reports/reports.service.js';
import { SOURCE_LABELS, SOURCES } from '../customers/customers.service.js';
import { csv, isoDate } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { changePct, istEndOfDay, istMonthStart, istStartOfDay, pct, topWithOther } from '../reports/report-math.js';

export const dashboardQuery = z.object({ from: isoDate, to: isoDate, source: csv });

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** Dashboard (M1): KPIs, trends and lists for the selected period. Cached for 60 seconds. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly settings: SettingsService,
    private readonly reports: ReportsService,
  ) {}

  async get(q: z.infer<typeof dashboardQuery>) {
    const to = q.to ? istEndOfDay(q.to) : istEndOfDay(new Date());
    const from = q.from ? istStartOfDay(q.from) : istStartOfDay(new Date(to.getTime() - 29 * 86400000));
    if (from > to) throw new BadRequestException({ message: 'The start date must be before the end date.' });
    const source = q.source?.filter((s) => (SOURCES as readonly string[]).includes(s));
    const key = `dashboard:${from.toISOString()}:${to.toISOString()}:${(source ?? []).join(',')}`;
    return this.kv.cached(key, 60, () => this.compute(from, to, source));
  }

  private async compute(from: Date, to: Date, source?: string[]) {
    const rules = await this.settings.get('reports');
    const cutoff = new Date(Date.now() - rules.inactiveDays * 86400000);
    const span = to.getTime() - from.getTime() + 1;
    const prevTo = new Date(from.getTime() - 1);
    const prevFrom = new Date(prevTo.getTime() - span + 1);
    const f: ReportFilters = { from, to, source: source?.length ? source : undefined };
    const srcSql = source?.length ? Prisma.sql` AND c.source::text = ANY(${source}::text[])` : Prisma.empty;

    const [counts] = await this.prisma.$queryRaw<{ total: number; newp: number; repeat: number; inactive: number }[]>`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE c."createdAt" BETWEEN ${from} AND ${to})::int AS newp,
        count(*) FILTER (WHERE c."orderCount" >= 2)::int AS repeat,
        count(*) FILTER (WHERE coalesce(c."lastOrderAt", c."createdAt") < ${cutoff})::int AS inactive
      FROM customers c WHERE c.status = 'ACTIVE'${srcSql}`;

    const [sales, prevSales, trend, topProducts, bySourceRows, stateRows, recent, camp, campaigns, sample, lastSync] = await Promise.all([
      this.reports.salesTotals(f),
      this.reports.salesTotals({ ...f, from: prevFrom, to: prevTo }),
      this.reports.monthly({ ...f, from: istMonthStart(to, 11), to }),
      this.reports.byProduct(f, 5),
      this.prisma.customer.groupBy({ by: ['source'], where: { status: 'ACTIVE' }, _count: true }),
      this.prisma.$queryRaw<{ state: string | null; count: number }[]>`
        SELECT c.state, count(*)::int AS count FROM customers c WHERE c.status = 'ACTIVE'${srcSql} GROUP BY c.state`,
      this.prisma.order.findMany({
        where: source?.length ? { customer: { source: { in: source as never } } } : {},
        orderBy: { placedAt: 'desc' },
        take: 5,
        include: { customer: { select: { id: true, fullName: true, state: true } } },
      }),
      this.prisma.$queryRaw<{ submitted: number; delivered: number; read: number; failed: number; rejected: number }[]>`
        SELECT count(*) FILTER (WHERE r.status NOT IN ('QUEUED', 'CANCELLED'))::int AS submitted,
          count(*) FILTER (WHERE r.status IN ('DELIVERED', 'READ'))::int AS delivered,
          count(*) FILTER (WHERE r.status = 'READ')::int AS read,
          count(*) FILTER (WHERE r.status = 'FAILED')::int AS failed,
          count(*) FILTER (WHERE r.status = 'REJECTED')::int AS rejected
        FROM campaign_recipients r JOIN campaigns cp ON cp.id = r."campaignId"
        WHERE coalesce(cp."startedAt", cp."createdAt") BETWEEN ${from} AND ${to}`,
      this.prisma.$queryRaw<{ id: string; name: string; status: string; estimate: unknown; recipients: number; delivered: number; read: number; startedAt: Date | null; scheduledAt: Date | null }[]>`
        SELECT cp.id, cp.name, cp.status::text AS status, cp.estimate, cp."startedAt", cp."scheduledAt",
          (SELECT count(*)::int FROM campaign_recipients r WHERE r."campaignId" = cp.id) AS recipients,
          (SELECT count(*)::int FROM campaign_recipients r WHERE r."campaignId" = cp.id AND r.status IN ('DELIVERED', 'READ')) AS delivered,
          (SELECT count(*)::int FROM campaign_recipients r WHERE r."campaignId" = cp.id AND r.status = 'READ') AS read
        FROM campaigns cp WHERE cp.status NOT IN ('DRAFT')
        ORDER BY cp."updatedAt" DESC LIMIT 4`,
      this.prisma.setting.findUnique({ where: { key: 'sample_data' } }),
      this.prisma.syncEvent.findFirst({ orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
    ]);

    const c = counts ?? { total: 0, newp: 0, repeat: 0, inactive: 0 };
    const a = camp[0] ?? { submitted: 0, delivered: 0, read: 0, failed: 0, rejected: 0 };
    const sourceCounts = new Map(bySourceRows.map((r) => [r.source as string, r._count]));
    return {
      period: { from, to, previousFrom: prevFrom, previousTo: prevTo },
      rules: { inactiveDays: rules.inactiveDays, salesStatuses: rules.salesStatuses, refundMode: rules.refundMode },
      kpis: {
        totalCustomers: n(c.total),
        newInPeriod: n(c.newp),
        repeatCustomers: n(c.repeat),
        repeatPct: pct(n(c.repeat), n(c.total), 0),
        inactiveCustomers: n(c.inactive),
        inactiveDays: rules.inactiveDays,
        orders: sales.orders,
        ordersPrevious: prevSales.orders,
        ordersChangePct: changePct(sales.orders, prevSales.orders),
        salesValue: sales.salesValue,
        salesPrevious: prevSales.salesValue,
        deliveryRate: n(a.submitted) ? pct(n(a.delivered), n(a.submitted)) : null, // null = nothing sent yet
        delivered: n(a.delivered),
        submitted: n(a.submitted),
      },
      trend,
      bySource: SOURCES.map((s) => ({ source: s, label: SOURCE_LABELS[s], count: sourceCounts.get(s) ?? 0 })),
      lifecycle: { new: n(c.newp), active: n(c.total) - n(c.inactive), repeat: n(c.repeat), inactive: n(c.inactive) },
      recentOrders: recent.map((o) => ({
        id: o.id,
        number: o.number,
        placedAt: o.placedAt,
        customerId: o.customer?.id ?? null,
        customerName: o.customer?.fullName ?? o.billingName ?? 'Unknown customer',
        isGuest: o.isGuest,
        state: o.customer?.state ?? o.billingState,
        total: Number(o.total),
        status: o.status,
      })),
      byState: topWithOther(
        stateRows.map((r) => ({ label: r.state ?? 'Unknown', count: n(r.count) })),
        7,
      ),
      campaignActivity: {
        submitted: n(a.submitted),
        delivered: n(a.delivered),
        read: n(a.read),
        failed: n(a.failed),
        rejected: n(a.rejected),
        campaigns: campaigns.map((cp) => {
          const est = (cp.estimate ?? {}) as { eligible?: number };
          return {
            id: cp.id,
            name: cp.name,
            status: cp.status,
            audience: n(cp.recipients) || n(est.eligible),
            delivered: ['SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED', 'FAILED'].includes(cp.status) ? n(cp.delivered) : null,
            read: ['SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED', 'FAILED'].includes(cp.status) ? n(cp.read) : null,
          };
        }),
      },
      topProducts,
      sampleData: Boolean(sample),
      lastSyncEventAt: lastSync?.receivedAt ?? null,
      generatedAt: new Date(),
    };
  }
}
