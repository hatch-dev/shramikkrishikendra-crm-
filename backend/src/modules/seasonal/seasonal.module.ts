import { Module } from '@nestjs/common';
import { SeasonalController } from './seasonal.controller.js';
import { SeasonalService } from './seasonal.service.js';
import { SegmentsModule } from '../segments/segments.module.js';

@Module({ imports: [SegmentsModule], controllers: [SeasonalController], providers: [SeasonalService], exports: [SeasonalService] })
export class SeasonalModule {}
