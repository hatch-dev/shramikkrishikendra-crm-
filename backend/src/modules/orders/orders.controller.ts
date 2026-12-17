import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { OrdersService, orderListQuery, type OrderListQuery } from './orders.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { WooRunsService } from '../woocommerce/woo-runs.service.js';
import { PrismaService } from '../../common/prisma.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const linkBody = z.object({ customerId: z.string().uuid() });
const exportBody = z.object({ filters: z.record(z.string(), z.unknown()).default({}), format: z.enum(['CSV', 'XLSX']).default('XLSX'), count: z.number().optional() });

@ApiTags('Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly exportsService: ExportsService,
    private readonly runs: WooRunsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  @ApiZodQuery(orderListQuery)
  @ApiOperation({ summary: 'WooCommerce orders (read-only, synced automatically).' })
  list(@Query(new ZodPipe(orderListQuery)) q: OrderListQuery) {
    return this.orders.list(q);
  }

  @Get('facets')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  facets() {
    return this.orders.facets();
  }

  @Post('export')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiZodBody(exportBody)
  export(@Body(new ZodPipe(exportBody)) body: z.infer<typeof exportBody>, @CurrentUser() actor: Actor) {
    const n = body.count !== undefined ? ` ${body.count.toLocaleString('en-IN')}` : '';
    return this.exportsService.request(actor, { kind: 'ORDERS', format: body.format, params: { filters: body.filters }, description: `Orders${n}` });
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  @ApiOperation({ summary: 'Read-only order detail: items, variations, addresses, status history, refunds.' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(id);
  }

  @Post(':id/link')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW, PERMISSIONS.CUSTOMERS_EDIT)
  @ApiZodBody(linkBody)
  @ApiOperation({ summary: 'Link an (unmatched) order to a CRM customer.' })
  link(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(linkBody)) body: z.infer<typeof linkBody>, @CurrentUser() actor: Actor) {
    return this.orders.link(id, body.customerId, actor);
  }

  @Post(':id/create-customer')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW, PERMISSIONS.CUSTOMERS_EDIT)
  @ApiOperation({ summary: 'Create a customer from an unmatched order’s billing details and link it.' })
  createCustomer(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.orders.createCustomer(id, actor);
  }

  @Post(':id/resync')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  @ApiOperation({ summary: 'Fetch this order again from WooCommerce.' })
  async resync(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const o = await this.prisma.order.findUnique({ where: { id }, select: { wooOrderId: true } });
    if (!o) throw new NotFoundException('Order not found');
    const r = await this.runs.syncOrder(o.wooOrderId, actor);
    return { ...r, order: await this.orders.get(id) };
  }
}
