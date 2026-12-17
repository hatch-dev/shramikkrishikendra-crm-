import 'reflect-metadata';
import argon2 from 'argon2';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../../src/bootstrap.js';
import { PrismaService } from '../../src/common/prisma.service.js';
import { ALL_PERMISSIONS, SUPER_ADMIN_ROLE } from '../../src/common/permissions.js';
import { ARGON2_OPTIONS } from '../../src/modules/auth/auth.service.js';
import { QueueService } from '../../src/queue/queue.service.js';

export const ADMIN = { email: 'e2e.admin@example.com', password: 'E2e-Test-Password-1234', name: 'E2E Admin' };

export interface TestCtx {
  app: NestFastifyApplication;
  prisma: PrismaService;
  queue: QueueService;
}

export async function startApp(): Promise<TestCtx> {
  const app = await createApp({ logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const prisma = app.get(PrismaService);
  const queue = app.get(QueueService);
  await queue.startProcessing('api');
  const role = await prisma.role.upsert({
    where: { key: SUPER_ADMIN_ROLE.key },
    create: { key: SUPER_ADMIN_ROLE.key, name: SUPER_ADMIN_ROLE.name, permissions: ALL_PERMISSIONS, editable: false },
    update: { permissions: ALL_PERMISSIONS },
  });
  await prisma.user.upsert({
    where: { email: ADMIN.email },
    create: { email: ADMIN.email, name: ADMIN.name, passwordHash: await argon2.hash(ADMIN.password, ARGON2_OPTIONS), roleId: role.id, status: 'ACTIVE' },
    update: { failedLoginCount: 0, lockedUntil: null },
  });
  return { app, prisma, queue };
}

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Record<string, string | string[] | undefined>;
  cookies: { name: string; value: string; path?: string; httpOnly?: boolean; sameSite?: string }[];
}

export async function call<T = any>(
  app: NestFastifyApplication,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  opts: { token?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; rawBody?: string } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.cookie = opts.cookie;
  let payload: string | undefined;
  if (opts.rawBody !== undefined) payload = opts.rawBody;
  else if (opts.body !== undefined) payload = JSON.stringify(opts.body);
  if (payload !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  const r = await app.getHttpAdapter().getInstance().inject({ method, url: `/api/v1${url}`, headers, payload });
  let body: any = r.body;
  try {
    body = r.json();
  } catch {
    /* not JSON */
  }
  return { status: r.statusCode, body, headers: r.headers as Res['headers'], cookies: r.cookies as Res['cookies'] };
}

export async function login(app: NestFastifyApplication) {
  const r = await call(app, 'POST', '/auth/login', { body: { email: ADMIN.email, password: ADMIN.password } });
  if (r.status !== 200 && r.status !== 201) throw new Error(`login failed: ${r.status} ${JSON.stringify(r.body)}`);
  const rt = r.cookies.find((c) => c.name === 'skk_rt');
  return { token: r.body.accessToken as string, cookie: rt ? `skk_rt=${rt.value}` : '' };
}
