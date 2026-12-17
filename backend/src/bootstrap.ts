import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyMultipart from '@fastify/multipart';
import { AppModule } from './app.module.js';
import { env } from './config/env.js';

export async function createApp(opts: { logger?: boolean } = {}) {
  const adapter = new FastifyAdapter({ trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    rawBody: true,
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
  });
  app.setGlobalPrefix('api/v1');
  await app.register(fastifyCookie as never);
  await app.register(fastifyHelmet as never, { contentSecurityPolicy: false } as never);
  await app.register(fastifyMultipart as never, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } } as never);
  const origins = env().CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  app.enableCors({ origin: origins.length ? origins : false, credentials: true });
  app.enableShutdownHooks();
  return app;
}

export function buildOpenApi(app: NestFastifyApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Shramik CRM API')
    .setDescription(
      'REST API for the Shramik Krishi Kendra CRM. Authenticate with POST /api/v1/auth/login, then send the access token as a Bearer token. The refresh token is an httpOnly cookie rotated by POST /api/v1/auth/refresh.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .addServer(env().API_PUBLIC_URL)
    .build();
  return SwaggerModule.createDocument(app, config);
}
