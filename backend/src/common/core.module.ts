import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaService } from './prisma.service.js';
import { KvService } from './kv.service.js';
import { StorageService } from './storage.service.js';
import { MailService } from './mail.service.js';
import { QueueService } from '../queue/queue.service.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { SettingsService } from '../modules/settings/settings.service.js';
import { env } from '../config/env.js';

/** Infrastructure shared by every feature module (API and worker). */
@Global()
@Module({
  imports: [
    JwtModule.register({
      secret: env().JWT_ACCESS_SECRET,
      signOptions: { issuer: 'shramik-crm', audience: 'shramik-crm-admin' },
      verifyOptions: { issuer: 'shramik-crm', audience: 'shramik-crm-admin', algorithms: ['HS256'] },
    }),
  ],
  providers: [PrismaService, KvService, StorageService, MailService, QueueService, AuditService, SettingsService],
  exports: [JwtModule, PrismaService, KvService, StorageService, MailService, QueueService, AuditService, SettingsService],
})
export class CoreModule {}
