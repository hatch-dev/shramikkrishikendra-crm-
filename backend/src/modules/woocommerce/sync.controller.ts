import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { WooRunsService } from './woo-runs.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe, csv, isoDate, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const eventsQuery = z.object({ ...pageQuery, q: z.string().trim().optional(), status: csv, topic: csv, from: isoDate, to: isoDate });
const runsQuery = z.object({ ...pageQuery, kind: z.string().optional() });
const dateStr = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Enter a valid date');
const rangeBody = z
  .object({ from: dateStr, to: dateStr })
  .refine((v) => new Date(v.from) <= new Date(v.to), { message: 'Start date must be before end date', path: ['to'] });
const migrationBody = z.object({ from: dateStr.optional() });

@ApiTags('WooCommerce sync')
@ApiBearerAuth()
@Controller('sync')
export class SyncController {
  constructor(private readonly runs: WooRunsService) {}

  @Get('status')
  @ApiOperation({ summary: 'Sync health for the top bar and Import / Export › WooCommerce sync.' })
  status() {
    return this.runs.status();
  }

  @Get('events')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  @ApiZodQuery(eventsQuery)
  @ApiOperation({ summary: 'Sync event log: every webhook and job with the reason for any failure.' })
  events(@Query(new ZodPipe(eventsQuery)) q: z.infer<typeof eventsQuery>) {
    return this.runs.events(q);
  }

  @Get('events/:id')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  event(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.event(id);
  }

  @Post('events/retry-failed')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  retryFailed(@CurrentUser() actor: Actor) {
    return this.runs.retryFailed(actor);
  }

  @Post('events/:id/retry')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.runs.retryEvent(id, actor);
  }

  @Get('runs')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  @ApiZodQuery(runsQuery)
  list(@Query(new ZodPipe(runsQuery)) q: z.infer<typeof runsQuery>) {
    return this.runs.runs(q.page, q.pageSize, q.kind);
  }

  @Post('orders/:wooId')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  @ApiOperation({ summary: 'Sync one order by WooCommerce ID now.' })
  syncOrder(@Param('wooId', ParseIntPipe) wooId: number, @CurrentUser() actor: Actor) {
    return this.runs.syncOrder(wooId, actor);
  }

  @Post('range')
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  @ApiZodBody(rangeBody)
  @ApiOperation({ summary: 'Sync orders created in a date range (background run).' })
  range(@Body(new ZodPipe(rangeBody)) body: z.infer<typeof rangeBody>, @CurrentUser() actor: Actor) {
    return this.runs.startRun('RANGE', body, actor);
  }

  @Post('reconcile')
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  @ApiOperation({ summary: 'Run reconciliation now (normally nightly at 3:00 am).' })
  reconcile(@CurrentUser() actor: Actor) {
    return this.runs.startRun('RECONCILIATION', { trigger: 'manual' }, actor);
  }

  @Post('migration')
  @RequirePermissions(PERMISSIONS.SYNC_CONTROL)
  @ApiZodBody(migrationBody)
  @ApiOperation({ summary: 'Historical migration: customers, then products, then orders from the agreed start date.' })
  migration(@Body(new ZodPipe(migrationBody)) body: z.infer<typeof migrationBody>, @CurrentUser() actor: Actor) {
    return this.runs.startRun('MIGRATION', { from: body.from }, actor);
  }
}
