import { Module } from '@nestjs/common';
import { SegmentsModule } from '../segments/segments.module.js';
import { ListsModule } from '../lists/lists.module.js';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { CampaignsService } from './campaigns.service.js';
import { DispatchService } from './dispatch.service.js';
import { CampaignsController } from './campaigns.controller.js';

/** WhatsApp campaigns: builder, approvals, dispatch and results. */
@Module({
  imports: [SegmentsModule, ListsModule, WhatsAppModule],
  controllers: [CampaignsController],
  providers: [CampaignsService, DispatchService],
  exports: [CampaignsService],
})
export class CampaignsModule {}
