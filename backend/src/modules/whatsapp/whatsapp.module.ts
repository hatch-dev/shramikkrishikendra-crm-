import { Module } from '@nestjs/common';
import { WhatsAppService } from './whatsapp.service.js';
import { SuppressionsController, WhatsAppController, WhatsAppSettingsController, WhatsAppWebhookController } from './whatsapp.controller.js';

/** WhatsApp Cloud API integration: status, templates, webhooks, opt-outs and suppressions. */
@Module({
  controllers: [WhatsAppController, WhatsAppSettingsController, WhatsAppWebhookController, SuppressionsController],
  providers: [WhatsAppService],
  exports: [WhatsAppService],
})
export class WhatsAppModule {}
