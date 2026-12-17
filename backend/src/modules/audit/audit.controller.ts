import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodQuery, ZodPipe, isoDate, pageQuery } from '../../common/zod.js';
import { paged, skipTake } from '../../common/pagination.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import { ExportsService } from '../exports/exports.service.js';
import { describeAgent, maskIp } from '../users/users.controller.js';

type AuditRow = { ip: string | null; userAgent: string | null } & Record<string, unknown>;
/** The screen shows a masked IP and a short device name; the export keeps the stored values. */
function present<T extends AuditRow>(e: T) {
  const { userAgent, ...rest } = e;
  return { ...rest, ip: maskIp(e.ip), device: userAgent ? describeAgent(userAgent) : null };
}

export const auditQuery = z.object({
  ...pageQuery,
  q: z.string().optional(),
  userId: z.string().uuid().optional(),
  action: z.string().optional(),
  module: z.string().optional(),
  from: isoDate,
  to: isoDate,
});

export function auditWhere(q: z.infer<typeof auditQuery>): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (q.userId) where.userId = q.userId;
  if (q.action) where.action = q.action;
  if (q.module) where.module = q.module;
  if (q.from || q.to) where.at = { gte: q.from, lte: q.to ? new Date(q.to.getTime() + 86399999) : undefined };
  if (q.q) {
    where.OR = [
      { recordLabel: { contains: q.q, mode: 'insensitive' } },
      { userName: { contains: q.q, mode: 'insensitive' } },
      { details: { contains: q.q, mode: 'insensitive' } },
      { recordId: q.q },
    ];
  }
  return where;
}

@ApiTags('Audit log')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exportsService: ExportsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.AUDIT_VIEW)
  @ApiZodQuery(auditQuery)
  @ApiOperation({ summary: 'Filterable audit log. Entries cannot be edited or deleted.' })
  async list(@Query(new ZodPipe(auditQuery)) q: z.infer<typeof auditQuery>) {
    const where = auditWhere(q);
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { at: 'desc' }, ...skipTake(q.page, q.pageSize) }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paged(items.map(present), total, q.page, q.pageSize);
  }

  @Get('facets')
  @RequirePermissions(PERMISSIONS.AUDIT_VIEW)
  async facets() {
    const [actions, modules, users] = await Promise.all([
      this.prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
      this.prisma.auditLog.findMany({ distinct: ['module'], select: { module: true }, orderBy: { module: 'asc' } }),
      this.prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { actions: actions.map((a) => a.action), modules: modules.map((m) => m.module), users };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.AUDIT_VIEW)
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const e = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Audit entry not found');
    return present(e);
  }

  @Post('export')
  @RequirePermissions(PERMISSIONS.AUDIT_VIEW, PERMISSIONS.DATA_EXPORT)
  @ApiOperation({ summary: 'Export the filtered audit log (background job).' })
  async export(@Body() body: { filters?: Record<string, unknown>; format?: 'CSV' | 'XLSX' }, @CurrentUser() actor: Actor) {
    return this.exportsService.request(actor, { kind: 'AUDIT', format: body?.format ?? 'XLSX', params: { filters: body?.filters ?? {} }, description: 'Audit log' });
  }
}
