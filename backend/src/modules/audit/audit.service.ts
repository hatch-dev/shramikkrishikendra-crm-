import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import type { Actor } from '../../common/actor.js';
import { Prisma } from '../../generated/prisma/client.js';

export interface AuditEntry {
  action: string;
  module: string;
  recordType?: string;
  recordId?: string;
  recordLabel?: string;
  details?: string;
  before?: unknown;
  after?: unknown;
}

/** Writes append-only audit records for sensitive actions (M10, security section). */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  async log(actor: Partial<Actor> | null, entry: AuditEntry, tx?: Prisma.TransactionClient) {
    const db = tx ?? this.prisma;
    try {
      await db.auditLog.create({
        data: {
          userId: actor?.id ?? null,
          userName: actor?.name ?? (actor?.email ? undefined : 'System'),
          userRole: actor?.roleName ?? null,
          ip: actor?.ip ?? null,
          userAgent: actor?.userAgent ?? null,
          action: entry.action,
          module: entry.module,
          recordType: entry.recordType,
          recordId: entry.recordId,
          recordLabel: entry.recordLabel,
          details: entry.details,
          before: entry.before === undefined ? undefined : (JSON.parse(JSON.stringify(entry.before)) as Prisma.InputJsonValue),
          after: entry.after === undefined ? undefined : (JSON.parse(JSON.stringify(entry.after)) as Prisma.InputJsonValue),
        },
      });
    } catch (e) {
      if (tx) throw e;
      this.logger.error(`Failed to write audit entry ${entry.module}/${entry.action}: ${(e as Error).message}`);
    }
  }
}
