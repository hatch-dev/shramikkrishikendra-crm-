import { Module } from '@nestjs/common';
import { ListsController } from './lists.controller.js';
import { ListsService } from './lists.service.js';
import { SegmentsModule } from '../segments/segments.module.js';

@Module({ imports: [SegmentsModule], controllers: [ListsController], providers: [ListsService], exports: [ListsService] })
export class ListsModule {}
