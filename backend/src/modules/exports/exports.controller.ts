import { BadRequestException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, Res, ForbiddenException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { StorageService } from '../../common/storage.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PERMISSIONS, Public, RequirePermissions } from '../../common/permissions.js';
import { ZodPipe, pageQuery } from '../../common/zod.js';
import { paged, skipTake } from '../../common/pagination.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const listQuery = z.object({ ...pageQuery });

@ApiTags('Exports')
@Controller()
export class ExportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  @ApiBearerAuth()
  @Get('exports')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiOperation({ summary: 'Export centre: all exports and their status.' })
  async list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    const [items, total] = await Promise.all([
      this.prisma.exportJob.findMany({ orderBy: { createdAt: 'desc' }, ...skipTake(q.page, q.pageSize) }),
      this.prisma.exportJob.count(),
    ]);
    const now = new Date();
    return paged(
      items.map((e) => ({ ...e, filePath: undefined, status: e.status === 'READY' && e.expiresAt && e.expiresAt < now ? 'EXPIRED' : e.status })),
      total,
      q.page,
      q.pageSize,
    );
  }

  @ApiBearerAuth()
  @Get('exports/:id')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const e = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Export not found');
    return { ...e, filePath: undefined };
  }

  @ApiBearerAuth()
  @Get('exports/:id/link')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiOperation({ summary: 'Signed, expiring download link for a ready export.' })
  async link(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const e = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Export not found');
    if (e.status !== 'READY' || !e.filePath || !e.expiresAt || e.expiresAt < new Date()) {
      throw new BadRequestException({ message: 'This export is not available for download.', code: 'EXPORT_NOT_READY' });
    }
    const linkExpiry = new Date(Math.min(e.expiresAt.getTime(), Date.now() + 5 * 60000));
    await this.audit.log(actor, { action: 'Export downloaded', module: 'Import / Export', recordType: 'Export', recordId: e.id, recordLabel: e.description, details: e.fileName ?? undefined });
    return { url: this.storage.signedPath('export', e.id, linkExpiry), expiresAt: linkExpiry };
  }

  @Public()
  @Get('files/export/:id')
  @ApiOperation({ summary: 'Download through a signed link (no bearer token needed; link expires).' })
  async download(@Param('id', ParseUUIDPipe) id: string, @Query('exp') exp: string, @Query('sig') sig: string, @Res() reply: FastifyReply) {
    if (!this.storage.verifySignature('export', id, exp, sig)) throw new ForbiddenException({ message: 'This download link is invalid or has expired.' });
    const e = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!e?.filePath || e.status !== 'READY') throw new NotFoundException('Export file not found');
    const type = e.format === 'CSV' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    void reply
      .header('Content-Type', type)
      .header('Content-Disposition', `attachment; filename="${e.fileName}"`)
      .header('Cache-Control', 'no-store')
      .send(this.storage.stream(e.filePath));
  }
}
