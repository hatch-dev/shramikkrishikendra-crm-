import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { PERMISSIONS, Public, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import { WhatsAppService, suppressionCreate, suppressionRemove, suppressionsQuery, templatesQuery } from './whatsapp.service.js';
import type { z } from 'zod';

@ApiTags('WhatsApp')
@ApiBearerAuth()
@Controller('whatsapp')
export class WhatsAppController {
  constructor(private readonly wa: WhatsAppService) {}

  @Get('status')
  @ApiOperation({ summary: 'Provider connection status (cached 5 minutes). Never reports connected without a live API answer.' })
  status() {
    return this.wa.status();
  }

  @Get('templates')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  @ApiZodQuery(templatesQuery)
  @ApiOperation({ summary: 'Templates synced from the provider, with the last sync result.' })
  templates(@Query(new ZodPipe(templatesQuery)) q: z.infer<typeof templatesQuery>) {
    return this.wa.templates(q);
  }

  @Get('templates/:id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_PREPARE)
  template(@Param('id', ParseUUIDPipe) id: string) {
    return this.wa.template(id);
  }

  @Post('templates/sync')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  @ApiOperation({ summary: 'Pull templates from the WhatsApp Cloud API. 400 PROVIDER_NOT_CONNECTED when not configured.' })
  sync(@CurrentUser() actor: Actor) {
    return this.wa.syncTemplates(actor);
  }
}

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings/whatsapp')
export class WhatsAppSettingsController {
  constructor(private readonly wa: WhatsAppService) {}

  @Post('test')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Test the WhatsApp Cloud API credentials with a live call (phone number info).' })
  test(@CurrentUser() actor: Actor) {
    return this.wa.testConnection(actor);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  constructor(private readonly wa: WhatsAppService) {}

  @Get()
  @Public()
  @Header('Content-Type', 'text/plain')
  @ApiOperation({ summary: 'Meta webhook verification (hub.challenge echo when hub.verify_token matches).' })
  verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    return this.wa.verifySubscription(mode, token, challenge);
  }

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Delivery statuses and replies. Requires a valid X-Hub-Signature-256 (HMAC of the raw body with the app secret).' })
  receive(@Req() req: RawBodyRequest<FastifyRequest>, @Headers('x-hub-signature-256') signature?: string) {
    return this.wa.receive(req.rawBody, signature);
  }
}

@ApiTags('Compliance')
@ApiBearerAuth()
@Controller('suppressions')
export class SuppressionsController {
  constructor(private readonly wa: WhatsAppService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiZodQuery(suppressionsQuery)
  list(@Query(new ZodPipe(suppressionsQuery)) q: z.infer<typeof suppressionsQuery>) {
    return this.wa.suppressions(q);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  @ApiZodBody(suppressionCreate)
  @ApiOperation({ summary: 'Suppress a number: it is excluded from every campaign.' })
  add(@CurrentUser() actor: Actor, @Body(new ZodPipe(suppressionCreate)) body: z.infer<typeof suppressionCreate>) {
    return this.wa.addSuppression(actor, body);
  }

  @Delete(':id')
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  @ApiZodBody(suppressionRemove)
  remove(@CurrentUser() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(suppressionRemove)) body: z.infer<typeof suppressionRemove>) {
    return this.wa.removeSuppression(actor, id, body.reason);
  }
}

