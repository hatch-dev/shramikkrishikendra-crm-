import { Module } from '@nestjs/common';
import { UsersController } from './users.controller.js';
import { AuditController } from '../audit/audit.controller.js';
import { AuditExportSource } from '../audit/audit-export.source.js';

@Module({ controllers: [UsersController, AuditController], providers: [AuditExportSource] })
export class UsersModule {}
