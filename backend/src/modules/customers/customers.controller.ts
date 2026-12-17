import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CustomersService, consentInput, customerInput, customerListQuery, type CustomerListQuery } from './customers.service.js';
import { DuplicatesService, mergeInput } from './duplicates.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const idsBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000), reason: z.string().max(500).optional().nullable() });
const tagBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000), tag: z.string().trim().min(1).max(60) });
const assignBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000), userId: z.string().uuid().nullable() });
const noteBody = z.object({ body: z.string().trim().min(1, 'Write a note first').max(4000) });
const exportBody = z.object({
  filters: z.record(z.string(), z.unknown()).default({}),
  format: z.enum(['CSV', 'XLSX']).default('XLSX'),
  includeConsent: z.boolean().default(true),
  count: z.number().optional(),
});
const pageOnly = z.object(pageQuery);

@ApiTags('Customers')
@ApiBearerAuth()
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly duplicates: DuplicatesService,
    private readonly exportsService: ExportsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(customerListQuery)
  @ApiOperation({ summary: 'Search and filter customers (server-side paginated).' })
  list(@Query(new ZodPipe(customerListQuery)) q: CustomerListQuery) {
    return this.customers.list(q);
  }

  @Get('counts')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  counts() {
    return this.customers.counts();
  }

  @Get('facets')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Filter options: states, districts, sources, tags, crops, custom fields, users.' })
  facets() {
    return this.customers.facets();
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_EDIT)
  @ApiZodBody(customerInput)
  @ApiOperation({ summary: 'Create a customer. 409 POSSIBLE_DUPLICATE unless duplicateAction = "review".' })
  create(@Body(new ZodPipe(customerInput)) body: z.infer<typeof customerInput>, @CurrentUser() actor: Actor) {
    return this.customers.create(body, actor);
  }

  @Post('archive')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_ARCHIVE)
  @ApiZodBody(idsBody)
  archive(@Body(new ZodPipe(idsBody)) body: z.infer<typeof idsBody>, @CurrentUser() actor: Actor) {
    return this.customers.archive(body.ids, body.reason ?? null, actor);
  }

  @Post('tags')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_TAGS)
  @ApiZodBody(tagBody)
  addTag(@Body(new ZodPipe(tagBody)) body: z.infer<typeof tagBody>, @CurrentUser() actor: Actor) {
    return this.customers.addTag(body.ids, body.tag, actor);
  }

  @Post('assign')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_EDIT)
  @ApiZodBody(assignBody)
  assign(@Body(new ZodPipe(assignBody)) body: z.infer<typeof assignBody>, @CurrentUser() actor: Actor) {
    return this.customers.assign(body.ids, body.userId, actor);
  }

  @Post('export')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiZodBody(exportBody)
  @ApiOperation({ summary: 'Export filtered customers (background job; link expires in 24 h; audited).' })
  export(@Body(new ZodPipe(exportBody)) body: z.infer<typeof exportBody>, @CurrentUser() actor: Actor) {
    const n = body.count !== undefined ? `${body.count.toLocaleString('en-IN')} ` : '';
    return this.exportsService.request(actor, { kind: 'CUSTOMERS', format: body.format, params: { filters: body.filters, includeConsent: body.includeConsent }, description: `Customers ${n}`.trim() });
  }

  // ── Duplicates ──
  @Get('duplicates')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  @ApiOperation({ summary: 'Review queue of possible duplicate pairs.' })
  duplicateQueue(@Query(new ZodPipe(pageOnly)) q: z.infer<typeof pageOnly>) {
    return this.duplicates.queueList(q.page, q.pageSize);
  }

  @Get('duplicates/:pairId')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  compare(@Param('pairId', ParseUUIDPipe) pairId: string) {
    return this.duplicates.compare(pairId);
  }

  @Post('duplicates/:pairId/merge')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  @ApiZodBody(mergeInput)
  @ApiOperation({ summary: 'Merge two profiles into one (not reversible; audited).' })
  merge(@Param('pairId', ParseUUIDPipe) pairId: string, @Body(new ZodPipe(mergeInput)) body: z.infer<typeof mergeInput>, @CurrentUser() actor: Actor) {
    return this.duplicates.merge(pairId, body, actor);
  }

  @Post('duplicates/:pairId/dismiss')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  dismiss(@Param('pairId', ParseUUIDPipe) pairId: string, @CurrentUser() actor: Actor) {
    return this.duplicates.dismiss(pairId, actor);
  }

  @Post('duplicates/:pairId/skip')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  skip(@Param('pairId', ParseUUIDPipe) pairId: string) {
    return this.duplicates.skip(pairId);
  }

  @Post('duplicates/scan')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MERGE)
  @ApiOperation({ summary: 'Run the duplicate scan now (normally weekly).' })
  scan() {
    return this.duplicates.scan();
  }

  // ── Single customer ──
  @Get(':id')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.get(id);
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_EDIT)
  @ApiZodBody(customerInput)
  @ApiOperation({ summary: 'Edit a customer. Changes stay in the CRM and are never sent to WooCommerce.' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(customerInput)) body: z.infer<typeof customerInput>, @CurrentUser() actor: Actor) {
    return this.customers.update(id, body, actor);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_ARCHIVE)
  archiveOne(@Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }, @CurrentUser() actor: Actor) {
    return this.customers.archive([id], body?.reason ?? null, actor);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_ARCHIVE)
  restore(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.customers.restore(id, actor);
  }

  @Get(':id/orders')
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  orders(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(pageOnly)) q: z.infer<typeof pageOnly>) {
    return this.customers.orders(id, q.page, q.pageSize);
  }

  @Get(':id/notes')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  notes(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.notes(id);
  }

  @Post(':id/notes')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_NOTES)
  @ApiZodBody(noteBody)
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(noteBody)) body: z.infer<typeof noteBody>, @CurrentUser() actor: Actor) {
    return this.customers.addNote(id, body.body, actor);
  }

  @Delete(':id/tags/:tag')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_TAGS)
  removeTag(@Param('id', ParseUUIDPipe) id: string, @Param('tag') tag: string, @CurrentUser() actor: Actor) {
    return this.customers.removeTag(id, decodeURIComponent(tag), actor);
  }

  @Post(':id/consent')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_CONSENT)
  @ApiZodBody(consentInput)
  @ApiOperation({ summary: 'Update consent or record an opt-out. Kept as consent history.' })
  consent(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(consentInput)) body: z.infer<typeof consentInput>, @CurrentUser() actor: Actor) {
    return this.customers.setConsent(id, body, actor);
  }

  @Get(':id/campaigns')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  campaigns(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.campaignHistory(id);
  }

  @Get(':id/activity')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  activity(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.activity(id);
  }
}
