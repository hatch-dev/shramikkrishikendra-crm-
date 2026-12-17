import { Logger } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApi, createApp } from './bootstrap.js';
import { env } from './config/env.js';
import { QueueService } from './queue/queue.service.js';

async function main() {
  const app = await createApp();
  if (env().NODE_ENV !== 'production' || env().ENABLE_API_DOCS) {
    SwaggerModule.setup('api/docs', app, buildOpenApi(app), { jsonDocumentUrl: 'api/docs-json' });
  }
  await app.get(QueueService).startProcessing('api');
  await app.listen({ port: env().PORT, host: '0.0.0.0' });
  Logger.log(`API listening on port ${env().PORT} (public URL ${env().API_PUBLIC_URL}/api/v1, docs at /api/docs)`, 'Bootstrap');
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
