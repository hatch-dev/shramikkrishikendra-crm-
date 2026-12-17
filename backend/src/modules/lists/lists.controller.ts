import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ListsService, listCreate, listUpdate, membersQuery, type ListCreate } from './lists.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const listQuery = z.object({
  ...pageQuery,
  q: z.string().trim().optional(),
  type: z.enum(['STATIC', 'DYNAMIC']).optional(),
  ownerId: z.string().uuid().optional(),
});
const idsBody = z.object({ customerIds: z.array(z.string().uuid()).min(1).max(100000) });
const exportBody = z.object({ format: z.enum(['CSV', 'XLSX']).default('XLSX') });

@ApiTags('Lists')
@ApiBearerAuth()
@Controller('lists')
export class ListsController {
  constructor(
    private readonly lists: ListsService,
    private readonly exportsService: ExportsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(listQuery)
  @ApiOperation({ summary: 'Static and dynamic lists with member and eligible counts; tab counts and owners.' })
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.lists.list(q);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiZodBody(listCreate)
  @ApiOperation({ summary: 'Create a list: dynamic (segmentId or rules) or static (segment/rules snapshot or customerIds).' })
  create(@Body(new ZodPipe(listCreate)) body: ListCreate, @CurrentUser() actor: Actor) {
    return this.lists.create(body, actor);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'List detail with eligibility breakdown and campaigns using it.' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.lists.get(id);
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiZodBody(listUpdate)
  @ApiOperation({ summary: 'Rename, or change the rules of a dynamic list.' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(listUpdate)) body: z.infer<typeof listUpdate>, @CurrentUser() actor: Actor) {
    return this.lists.update(id, body, actor);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiOperation({ summary: 'Delete a list (never deletes customers). Blocked while a campaign uses it.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    await this.lists.remove(id, actor);
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiOperation({ summary: 'Re-run dynamic rules now; returns before → after.' })
  refresh(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.lists.refresh(id, actor);
  }

  @Get(':id/members')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(membersQuery)
  @ApiOperation({ summary: 'Members with campaign eligibility and exclusion reason.' })
  members(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(membersQuery)) q: z.infer<typeof membersQuery>) {
    return this.lists.members(id, q);
  }

  @Post(':id/members')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiZodBody(idsBody)
  add(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(idsBody)) body: z.infer<typeof idsBody>, @CurrentUser() actor: Actor) {
    return this.lists.addMembers(id, body.customerIds, actor);
  }

  @Post(':id/members/remove')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LISTS_EDIT)
  @ApiZodBody(idsBody)
  @ApiOperation({ summary: 'Remove members from a static list.' })
  removeMembers(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(idsBody)) body: z.infer<typeof idsBody>, @CurrentUser() actor: Actor) {
    return this.lists.removeMembers(id, body.customerIds, actor);
  }

  @Post(':id/export')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiZodBody(exportBody)
  async export(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(exportBody)) body: z.infer<typeof exportBody>, @CurrentUser() actor: Actor) {
    const l = await this.lists.get(id);
    return this.exportsService.request(actor, { kind: 'LIST', format: body.format, params: { listId: id }, description: `List · ${l.name}` });
  }
}
