import { Module } from '@nestjs/common';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { MatchingService } from './matching.service.js';
import { DuplicatesService } from './duplicates.service.js';
import { CustomerStatsService } from './customer-stats.service.js';
import { ErasureController, ErasureService } from './erasure.service.js';
import { RetentionService } from './retention.service.js';
import { ExportsModule } from '../exports/exports.module.js';

@Module({
  imports: [ExportsModule],
  controllers: [CustomersController, ErasureController],
  providers: [CustomersService, MatchingService, DuplicatesService, CustomerStatsService, ErasureService, RetentionService],
  exports: [CustomersService, MatchingService, DuplicatesService, CustomerStatsService],
})
export class CustomersModule {}
