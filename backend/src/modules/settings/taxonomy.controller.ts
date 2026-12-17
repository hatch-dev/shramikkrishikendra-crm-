import { Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const FIELD_TYPES = ['TEXT', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'DATE'] as const;

const tagBody = z.object({ name: z.string().trim().min(1, 'Enter a tag name').max(60, 'Keep tags under 60 characters') });
const fieldBody = z
  .object({
    label: z.string().trim().min(1, 'Enter a field name').max(80),
    type: z.enum(FIELD_TYPES),
    options: z.array(z.string().trim().min(1).max(60)).max(100).default([]),
    usedInFilters: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.type === 'SELECT' || v.type === 'MULTI_SELECT') && v.options.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one option' });
    }
  });
const fieldUpdate = z.object({
  label: z.string().trim().min(1, 'Enter a field name').max(80).optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
  usedInFilters: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

function keyFor(label: string) {
  const k = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return k || 'field';
}

/** Tags and custom field definitions (Settings › Tags and custom fields). */
@ApiTags('Settings')
@ApiBearerAuth()
@Controller('taxonomy')
export class TaxonomyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Tags (with usage), custom field definitions and crop types in use.' })
  async all() {
    const [tags, fields, crops] = await Promise.all([
      this.prisma.tag.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { customers: true } } } }),
      this.prisma.customFieldDefinition.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] }),
      this.prisma.$queryRaw<{ name: string; customers: bigint }[]>`
        SELECT crop AS name, count(*) AS customers FROM customers, unnest("cropTypes") AS crop
        WHERE status <> 'MERGED' GROUP BY crop ORDER BY count(*) DESC, crop`,
    ]);
    const usage = await Promise.all(
      fields.map((f) => this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM customers WHERE "customFields" ? ${f.key}`),
    );
    return {
      tags: tags.map((t) => ({ id: t.id, name: t.name, customers: t._count.customers, createdAt: t.createdAt })),
      customFields: fields.map((f, i) => ({ ...f, customers: Number(usage[i]?.[0]?.n ?? 0) })),
      crops: crops.map((c) => ({ name: c.name, customers: Number(c.customers) })),
    };
  }

  @Post('tags')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiZodBody(tagBody)
  async createTag(@Body(new ZodPipe(tagBody)) body: z.infer<typeof tagBody>, @CurrentUser() actor: Actor) {
    const exists = await this.prisma.tag.findFirst({ where: { name: { equals: body.name, mode: 'insensitive' } } });
    if (exists) throw new ConflictException({ message: `A tag named “${exists.name}” already exists.`, errors: [{ path: 'name', message: 'This tag already exists' }] });
    const tag = await this.prisma.tag.create({ data: { name: body.name } });
    await this.audit.log(actor, { action: 'Tag created', module: 'Settings', recordType: 'Tag', recordId: tag.id, recordLabel: tag.name });
    return tag;
  }

  @Put('tags/:id')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiZodBody(tagBody)
  async renameTag(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(tagBody)) body: z.infer<typeof tagBody>, @CurrentUser() actor: Actor) {
    const tag = await this.prisma.tag.findUnique({ where: { id } });
    if (!tag) throw new NotFoundException('Tag not found');
    const clash = await this.prisma.tag.findFirst({ where: { id: { not: id }, name: { equals: body.name, mode: 'insensitive' } } });
    if (clash) throw new ConflictException({ message: `A tag named “${clash.name}” already exists.`, errors: [{ path: 'name', message: 'This tag already exists' }] });
    const updated = await this.prisma.tag.update({ where: { id }, data: { name: body.name } });
    await this.audit.log(actor, { action: 'Tag renamed', module: 'Settings', recordType: 'Tag', recordId: id, recordLabel: body.name, before: { name: tag.name }, after: { name: body.name } });
    return updated;
  }

  @Delete('tags/:id')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Delete a tag and remove it from every customer. Segments using it stop matching.' })
  async deleteTag(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const tag = await this.prisma.tag.findUnique({ where: { id }, include: { _count: { select: { customers: true } } } });
    if (!tag) throw new NotFoundException('Tag not found');
    await this.prisma.tag.delete({ where: { id } });
    await this.audit.log(actor, { action: 'Tag deleted', module: 'Settings', recordType: 'Tag', recordId: id, recordLabel: tag.name, details: `Removed from ${tag._count.customers} customer(s)` });
    return { message: `Tag deleted and removed from ${tag._count.customers} customer(s).`, customers: tag._count.customers };
  }

  @Post('custom-fields')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiZodBody(fieldBody)
  async createField(@Body(new ZodPipe(fieldBody)) body: z.infer<typeof fieldBody>, @CurrentUser() actor: Actor) {
    const base = keyFor(body.label);
    if (['crop_type', 'crop_types', 'tags', 'state', 'district', 'city', 'mobile', 'email', 'name'].includes(base)) {
      throw new ConflictException({ message: 'That name is already a built-in customer field.', errors: [{ path: 'label', message: 'Built-in field: choose another name' }] });
    }
    let key = base;
    for (let i = 2; await this.prisma.customFieldDefinition.findUnique({ where: { key } }); i++) key = `${base}_${i}`;
    const max = await this.prisma.customFieldDefinition.aggregate({ _max: { sortOrder: true } });
    const field = await this.prisma.customFieldDefinition.create({
      data: { key, label: body.label, type: body.type, options: body.type === 'SELECT' || body.type === 'MULTI_SELECT' ? body.options : [], usedInFilters: body.usedInFilters, sortOrder: body.sortOrder ?? (max._max.sortOrder ?? 0) + 1 },
    });
    await this.audit.log(actor, { action: 'Custom field created', module: 'Settings', recordType: 'CustomField', recordId: field.id, recordLabel: field.label, after: { type: field.type, options: field.options } });
    return field;
  }

  @Put('custom-fields/:id')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiZodBody(fieldUpdate)
  @ApiOperation({ summary: 'Rename a custom field or change its options. The type cannot change once created.' })
  async updateField(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(fieldUpdate)) body: z.infer<typeof fieldUpdate>, @CurrentUser() actor: Actor) {
    const f = await this.prisma.customFieldDefinition.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('Custom field not found');
    if (body.options && (f.type === 'SELECT' || f.type === 'MULTI_SELECT') && body.options.length === 0) {
      throw new ConflictException({ message: 'Validation failed', errors: [{ path: 'options', message: 'Add at least one option' }] });
    }
    const updated = await this.prisma.customFieldDefinition.update({
      where: { id },
      data: { label: body.label, options: f.type === 'SELECT' || f.type === 'MULTI_SELECT' ? body.options : undefined, usedInFilters: body.usedInFilters, sortOrder: body.sortOrder },
    });
    await this.audit.log(actor, { action: 'Custom field edited', module: 'Settings', recordType: 'CustomField', recordId: id, recordLabel: updated.label, before: { label: f.label, options: f.options, usedInFilters: f.usedInFilters }, after: { label: updated.label, options: updated.options, usedInFilters: updated.usedInFilters } });
    return updated;
  }

  @Delete('custom-fields/:id')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Delete a custom field and its stored values on every customer.' })
  async deleteField(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const f = await this.prisma.customFieldDefinition.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('Custom field not found');
    const n = await this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`UPDATE customers SET "customFields" = "customFields" - ${f.key} WHERE "customFields" ? ${f.key}`;
      await tx.customFieldDefinition.delete({ where: { id } });
      await this.audit.log(actor, { action: 'Custom field deleted', module: 'Settings', recordType: 'CustomField', recordId: id, recordLabel: f.label, details: `Values removed from ${count} customer(s)` }, tx);
      return count;
    });
    return { message: `Field deleted. Values removed from ${n} customer(s).`, customers: n };
  }
}
