import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { WooRunsService } from './woo-runs.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings/woocommerce')
export class WooSettingsController {
  constructor(private readonly runs: WooRunsService) {}

  @Post('test')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Test the WooCommerce connection with the saved store URL and keys (real request).' })
  test(@CurrentUser() actor: Actor) {
    return this.runs.testConnection(actor);
  }

  @Get('webhooks')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Webhook topics with their last delivery, and the delivery URL to register.' })
  webhooks() {
    return this.runs.webhookTopics();
  }

  @Post('webhooks/register')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Create the CRM webhooks in WooCommerce (writes only to WooCommerce webhook settings).' })
  register(@CurrentUser() actor: Actor) {
    return this.runs.registerWebhooks(actor);
  }
}
