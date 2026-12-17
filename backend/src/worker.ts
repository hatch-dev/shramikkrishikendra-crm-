import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';
import { QueueService } from './queue/queue.service.js';

async function main() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger: ['error', 'warn', 'log'] });
  app.enableShutdownHooks();
  await app.get(QueueService).startProcessing('worker');
  Logger.log('Worker started', 'Worker');
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
