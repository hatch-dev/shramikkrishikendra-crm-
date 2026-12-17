import { Module } from '@nestjs/common';
import { CoreModule } from './common/core.module.js';
import { FEATURE_MODULES } from './feature-modules.js';

/** Worker process: same services as the API, no HTTP server. Processes BullMQ queues. */
@Module({ imports: [CoreModule, ...FEATURE_MODULES] })
export class WorkerModule {}
