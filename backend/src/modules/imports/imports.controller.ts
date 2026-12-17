import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type {} from '@fastify/multipart';
import { z } from 'zod';
import { ImportsService, mappingInput, optionsInput, verifyConsentInput } from './imports.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const rowsQuery = z.object({ ...pageQuery, result: z.string().optional() });
const pageOnly = z.object(pageQuery);

@ApiTags('Imports')
@ApiBearerAuth()
@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] } })
  @ApiOperation({ summary: 'Step 1: upload an XLSX or CSV file. Returns headers, sample values and a suggested column mapping.' })
  async upload(@Req() req: FastifyRequest, @CurrentUser() actor: Actor) {
    if (!req.isMultipart()) throw new BadRequestException({ message: 'Upload the file as multipart/form-data in a field named "file".' });
    let file;
    try {
      file = await req.file();
    } catch (e) {
      throw new BadRequestException({ message: /too large/i.test((e as Error).message) ? 'The file is larger than the 25 MB limit.' : 'Could not read the upload.' });
    }
    if (!file) throw new BadRequestException({ message: 'Choose a file to upload.' });
    const buffer = await file.toBuffer().catch(() => {
      throw new BadRequestException({ message: 'The file is larger than the 25 MB limit.', code: 'FILE_TOO_LARGE' });
    });
    return this.imports.upload({ filename: file.filename, buffer }, actor);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Import history.' })
  list(@Query(new ZodPipe(pageOnly)) q: z.infer<typeof pageOnly>) {
    return this.imports.list(q.page, q.pageSize);
  }

  @Get('template')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Download the standard import template (XLSX).' })
  async template(@Res() reply: FastifyReply) {
    const buf = await this.imports.template();
    void reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="shramik_crm_customer_import_template.xlsx"')
      .header('Cache-Control', 'no-store')
      .send(buf);
  }

  @Get('fields')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'CRM fields a column can be mapped to (incl. custom fields).' })
  fields() {
    return this.imports.fields();
  }

  @Get('consent-pending')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Imported contacts with unverified marketing consent, by import batch.' })
  consentPending() {
    return this.imports.consentPending();
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(id);
  }

  @Put(':id/mapping')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiZodBody(mappingInput)
  @ApiOperation({ summary: 'Step 2: map file columns to CRM fields (mobile and full name are required).' })
  mapping(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(mappingInput)) body: z.infer<typeof mappingInput>, @CurrentUser() actor: Actor) {
    return this.imports.setMapping(id, body, actor);
  }

  @Post(':id/validate')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Step 3: normalise and validate every row; marks rows valid, error or possible duplicate.' })
  validate(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.validate(id);
  }

  @Get(':id/rows')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Row preview with normalised values (filter result=VALID,ERROR,DUPLICATE,CREATED,…).' })
  rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(rowsQuery)) q: z.infer<typeof rowsQuery>) {
    return this.imports.rows(id, q.result, q.page, q.pageSize);
  }

  @Get(':id/error-file')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Download error rows as CSV with an Errors column, to fix and re-import.' })
  async errorFile(@Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const f = await this.imports.errorFile(id);
    void reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${f.fileName}"`).header('Cache-Control', 'no-store').send(f.buffer);
  }

  @Put(':id/options')
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiZodBody(optionsInput)
  @ApiOperation({ summary: 'Step 4: duplicate action, overwrite fields, consent status and tags.' })
  options(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(optionsInput)) body: z.infer<typeof optionsInput>) {
    return this.imports.setOptions(id, body);
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  @ApiOperation({ summary: 'Step 5: run the import in background batches of 100.' })
  start(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.imports.start(id, actor);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  resume(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.imports.resume(id, actor);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_RUN)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.imports.cancel(id, actor);
  }

  @Post(':id/verify-consent')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_CONSENT)
  @ApiZodBody(verifyConsentInput)
  @ApiOperation({ summary: 'Mark every unverified contact from this import batch as opted in, with evidence (audited).' })
  verify(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(verifyConsentInput)) body: z.infer<typeof verifyConsentInput>, @CurrentUser() actor: Actor) {
    return this.imports.verifyConsent(id, body, actor);
  }
}
