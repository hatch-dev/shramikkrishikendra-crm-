import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Keeps each customer's purchase summary (orders, total spend, first/last purchase) in step with
 * their WooCommerce orders. Uses the agreed report rules: only "sales" statuses count, refunds deducted.
 */
@Injectable()
export class CustomerStatsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.MAINTENANCE, 'recompute-all-stats', () => this.recomputeAll());
  }

  async recompute(customerIds: (string | null | undefined)[], db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const ids = [...new Set(customerIds.filter((x): x is string => Boolean(x)))];
    if (!ids.length) return;
    const { salesStatuses } = await this.settings.get('reports');
    await db.$executeRaw`
      UPDATE customers c SET
        "orderCount" = s.cnt,
        "totalSpend" = s.spend,
        "maxOrderValue" = s.mx,
        "firstOrderAt" = s.first_at,
        "lastOrderAt" = s.last_at
      FROM (
        SELECT cu.id,
          count(o.id) FILTER (WHERE o.status = ANY(${salesStatuses}::text[]))::int AS cnt,
          coalesce(sum(o.total - o."refundTotal") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])), 0) AS spend,
          coalesce(max(o.total) FILTER (WHERE o.status = ANY(${salesStatuses}::text[])), 0) AS mx,
          min(o."placedAt") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])) AS first_at,
          max(o."placedAt") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])) AS last_at
        FROM customers cu
        LEFT JOIN orders o ON o."customerId" = cu.id
        WHERE cu.id = ANY(${ids}::uuid[])
        GROUP BY cu.id
      ) s
      WHERE c.id = s.id`;
  }

  async recomputeAll() {
    const batch = 2000;
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.customer.findMany({ select: { id: true }, orderBy: { id: 'asc' }, take: batch, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
      if (!rows.length) break;
      await this.recompute(rows.map((r) => r.id));
      cursor = rows[rows.length - 1]!.id;
    }
  }
}
