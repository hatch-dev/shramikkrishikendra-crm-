import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import { ExportsService } from '../exports/exports.service.js';
import {
  CampaignsService,
  approveInput,
  campaignInput,
  campaignUpdate,
  campaignsQuery,
  estimateInput,
  previewInput,
  reasonInput,
  recipientsQuery,
  rejectInput,
  submitInput,
  testInput,
  type CampaignInput,
} from './campaigns.service.js';

const exportBody = z.object({ format: z.enum(['CSV', 'XLSX']).default('XLSX') });
const previewQuery = z.object({ customerId: z.string().uuid().optional() });

@ApiTags('Campaigns')
@ApiBearerAuth()
@Controller('campaigns')
export class CampaignsController {
  constructor(
    private readonly campaigns: CampaignsService,
    private readonly exportsService: ExportsService,
  ) {}

  // ----- static routes first

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(campaignsQuery)
  @ApiOperation({ summary: 'Campaigns with status counts and this month’s delivery KPIs.' })
  list(@Query(new ZodPipe(campaignsQuery)) q: z.infer<typeof campaignsQuery>) {
    return this.campaigns.list(q);
  }

  @Post('estimate')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(estimateInput)
  @ApiOperation({ summary: 'Audience estimate: selected, overlap, exclusions by reason, eligible, empty variables.' })
  estimate(@Body(new ZodPipe(estimateInput)) body: z.infer<typeof estimateInput>) {
    return this.campaigns.estimate(body);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(previewInput)
  @ApiOperation({ summary: 'Render a template with a variable mapping for one customer.' })
  preview(@Body(new ZodPipe(previewInput)) body: z.infer<typeof previewInput>) {
    return this.campaigns.preview(body);
  }

  @Post('media')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] } })
  @ApiOperation({ summary: 'Upload header media (JPG/PNG ≤ 5 MB, MP4/3GP ≤ 16 MB, PDF). Returns a key to save on the campaign as headerMediaKey.' })
  async media(@Req() req: FastifyRequest, @CurrentUser() actor: Actor) {
    if (!req.isMultipart()) throw new BadRequestException({ message: 'Upload the file as multipart/form-data in a field named "file".' });
    const file = await req.file().catch(() => null);
    if (!file) throw new BadRequestException({ message: 'Choose a file to upload.' });
    const buffer = await file.toBuffer().catch(() => {
      throw new BadRequestException({ message: 'The file is too large.', code: 'FILE_TOO_LARGE' });
    });
    return this.campaigns.uploadMedia(actor, { filename: file.filename, mimetype: file.mimetype, buffer });
  }

  @Get('approvals')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_APPROVE)
  @ApiOperation({ summary: 'Campaigns waiting for approval, each with its pre-send checks.' })
  approvals() {
    return this.campaigns.approvals();
  }

  @Get('approvals/count')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  approvalsCount() {
    return this.campaigns.approvalsCount();
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(campaignInput)
  create(@CurrentUser() actor: Actor, @Body(new ZodPipe(campaignInput)) body: CampaignInput) {
    return this.campaigns.create(actor, body);
  }

  // ----- per campaign

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Campaign detail: template, mapping, funnel, failure reasons, events and allowed actions.' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.get(id);
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(campaignUpdate)
  @ApiOperation({ summary: 'Edit a draft (or a rejected campaign, which goes back to draft).' })
  update(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(campaignUpdate)) body: Partial<CampaignInput>) {
    return this.campaigns.update(actor, id, body);
  }

  @Delete(':id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  remove(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.remove(actor, id);
  }

  @Post(':id/duplicate')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  duplicate(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.duplicate(actor, id);
  }

  @Get(':id/preview')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(previewQuery)
  campaignPreview(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(previewQuery)) q: z.infer<typeof previewQuery>) {
    return this.campaigns.campaignPreview(id, q.customerId);
  }

  @Get(':id/media')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  async getMedia(@Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const m = await this.campaigns.media(id);
    return reply.header('Content-Type', m.mime).header('Cache-Control', 'private, max-age=300').header('Content-Disposition', `inline; filename="${m.name.replace(/"/g, '')}"`).send(m.stream);
  }

  @Get(':id/checks')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Pre-send checks (ok / warn / fail) recomputed now.' })
  checks(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.readiness(id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(testInput)
  @ApiOperation({ summary: 'Send a real test message to an opted-in, non-suppressed customer. 400 PROVIDER_NOT_CONNECTED when WhatsApp is not set up.' })
  test(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(testInput)) body: z.infer<typeof testInput>) {
    return this.campaigns.sendTest(actor, id, body.customerId);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodBody(submitInput)
  @ApiOperation({ summary: 'Send for approval. 400 NOT_READY with problems[] when a check fails.' })
  submit(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(submitInput)) body: z.infer<typeof submitInput>) {
    return this.campaigns.submit(actor, id, body);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_APPROVE)
  @ApiZodBody(approveInput)
  @ApiOperation({ summary: 'Approve: sends now, or schedules when the campaign (or scheduledAt here) has a time.' })
  approve(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(approveInput)) body: z.infer<typeof approveInput>) {
    return this.campaigns.approve(actor, id, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_APPROVE)
  @ApiZodBody(rejectInput)
  reject(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(rejectInput)) body: z.infer<typeof rejectInput>) {
    return this.campaigns.reject(actor, id, body.reason);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_CANCEL)
  @ApiZodBody(reasonInput)
  pause(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonInput)) body: z.infer<typeof reasonInput>) {
    return this.campaigns.pause(actor, id, body.reason);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_APPROVE)
  resume(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.resume(actor, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_CANCEL)
  @ApiZodBody(reasonInput)
  cancel(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonInput)) body: z.infer<typeof reasonInput>) {
    return this.campaigns.cancel(actor, id, body.reason);
  }

  @Post(':id/retry-failed')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_APPROVE)
  @ApiOperation({ summary: 'Re-queue retryable failures within the retry limit.' })
  retry(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.retryFailed(actor, id);
  }

  @Get(':id/recipients')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(recipientsQuery)
  recipients(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(recipientsQuery)) q: z.infer<typeof recipientsQuery>) {
    return this.campaigns.recipients(id, q);
  }

  @Post(':id/export-recipients')
  @RequirePermissions(PERMISSIONS.DATA_EXPORT)
  @ApiZodBody(exportBody)
  async exportRecipients(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(exportBody)) body: z.infer<typeof exportBody>) {
    const c = await this.campaigns.get(id);
    return this.exportsService.request(actor, { kind: 'CAMPAIGN_RECIPIENTS', format: body.format, params: { campaignId: id }, description: `Campaign recipients · ${c.name}` });
  }
}
