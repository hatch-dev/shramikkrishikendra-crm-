import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../common/prisma.service.js';
import { formatMobile } from '../../common/normalise.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import { PERMISSIONS } from '../../common/permissions.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Global search in the top bar: customers by name, mobile, email, PIN or ID; orders by number. */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(qRaw: string, actor: Actor) {
    const q = (qRaw ?? '').trim().slice(0, 100);
    if (q.length < 2) return { query: q, customers: [], orders: [] };
    const digits = q.replace(/\D/g, '');
    const canCustomers = actor.permissions.includes(PERMISSIONS.CUSTOMERS_VIEW);
    const canOrders = actor.permissions.includes(PERMISSIONS.ORDERS_VIEW);

    const or: Prisma.CustomerWhereInput[] = [
      { fullName: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { code: { startsWith: q.toUpperCase() } },
    ];
    if (digits.length >= 4 && digits.length === q.replace(/[\s+\-()]/g, '').length) {
      or.push({ mobile: { contains: digits.length > 10 ? digits.slice(-10) : digits } });
      if (digits.length === 6) or.push({ pincode: digits });
    }
    const orderNo = q.replace(/^#/, '');
    const [customers, orders] = await Promise.all([
      canCustomers
        ? this.prisma.customer.findMany({
            where: { status: { in: ['ACTIVE', 'ARCHIVED'] }, OR: or },
            orderBy: [{ status: 'asc' }, { lastOrderAt: { sort: 'desc', nulls: 'last' } }],
            take: 6,
            select: { id: true, code: true, fullName: true, mobile: true, district: true, state: true, status: true },
          })
        : [],
      canOrders && /^\d+$/.test(orderNo)
        ? this.prisma.order.findMany({
            where: { OR: [{ number: { startsWith: orderNo } }, ...(Number(orderNo) <= 2147483647 ? [{ wooOrderId: Number(orderNo) }] : [])] },
            orderBy: { placedAt: 'desc' },
            take: 5,
            include: { customer: { select: { fullName: true } } },
          })
        : [],
    ]);
    return {
      query: q,
      customers: customers.map((c) => ({ id: c.id, code: c.code, fullName: c.fullName, mobileDisplay: formatMobile(c.mobile), district: c.district, state: c.state, archived: c.status === 'ARCHIVED' })),
      orders: orders.map((o) => ({ id: o.id, number: o.number, customerName: o.customer?.fullName ?? o.billingName ?? 'Guest', total: Number(o.total), status: o.status, placedAt: o.placedAt })),
    };
  }
}

@ApiTags('Search')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly service: SearchService) {}

  @Get()
  @ApiQuery({ name: 'q', required: true })
  @ApiOperation({ summary: 'Global search: customers by name, mobile, email, PIN or customer ID; orders by number.' })
  search(@Query('q') q: string, @CurrentUser() actor: Actor) {
    return this.service.search(q, actor);
  }
}

@Module({ controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
