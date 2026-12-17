import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { SegmentsService, segmentInput, segmentUpdate, type SegmentInput, type SegmentUpdate } from './segments.service.js';
import { rulesSchema } from './rules.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const previewBody = z.object({ rules: rulesSchema });
const listQuery = z.object({ q: z.string().optional(), seasonal: z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? undefined : v === 'true')) });
const pageOnly = z.object(pageQuery);
const rulesCustomersBody = z.object({ rules: rulesSchema, ...pageQuery });

@ApiTags('Segments')
@ApiBearerAuth()
@Controller('segments')
export class SegmentsController {
  constructor(private readonly segments: SegmentsService) {}

  @Get('fields')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Filter catalogue: the 8 filter groups, their fields, operators and option sources.' })
  fields() {
    return this.segments.fields();
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodBody(previewBody)
  @ApiOperation({ summary: 'Live matching count with WhatsApp eligibility breakdown and a 5-customer preview.' })
  preview(@Body(new ZodPipe(previewBody)) body: z.infer<typeof previewBody>) {
    return this.segments.preview(body.rules);
  }

  @Post('preview/customers')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'All customers matching unsaved rules (paginated, with eligibility).' })
  previewCustomers(@Body(new ZodPipe(rulesCustomersBody)) body: z.infer<typeof rulesCustomersBody>) {
    return this.segments.customersForRules(body.rules, body.page, body.pageSize);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Saved segments with rule summary, count, owner.' })
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.segments.list(q);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.SEGMENTS_EDIT)
  @ApiZodBody(segmentInput)
  create(@Body(new ZodPipe(segmentInput)) body: SegmentInput, @CurrentUser() actor: Actor) {
    return this.segments.create(body, actor);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.segments.get(id);
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.SEGMENTS_EDIT)
  @ApiZodBody(segmentUpdate)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(segmentUpdate)) body: SegmentUpdate, @CurrentUser() actor: Actor) {
    return this.segments.update(id, body, actor);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.SEGMENTS_EDIT)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    await this.segments.remove(id, actor);
  }

  @Post(':id/refresh-count')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  refresh(@Param('id', ParseUUIDPipe) id: string) {
    return this.segments.refreshCount(id);
  }

  @Get(':id/customers')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  customers(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(pageOnly)) q: z.infer<typeof pageOnly>) {
    return this.segments.customers(id, q.page, q.pageSize);
  }
}
