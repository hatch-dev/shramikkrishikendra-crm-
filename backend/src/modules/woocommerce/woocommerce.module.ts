import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module.js';
import { WooClient } from './woo-client.js';
import { WooSyncService } from './woo-sync.service.js';
import { WooRunsService } from './woo-runs.service.js';
import { WooWebhookController } from './woo-webhook.controller.js';
import { SyncController } from './sync.controller.js';
import { WooSettingsController } from './woo-settings.controller.js';

/** WooCommerce integration (M4): REST client, webhooks, sync runs, reconciliation. Read-only towards the store. */
@Module({
  imports: [CustomersModule],
  controllers: [WooWebhookController, SyncController, WooSettingsController],
  providers: [WooClient, WooSyncService, WooRunsService],
  exports: [WooClient, WooSyncService, WooRunsService],
})
export class WooCommerceModule {}
