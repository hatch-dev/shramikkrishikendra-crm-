import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { describeAgent } from '../users/users.controller.js';
import { auditQuery, auditWhere } from './audit.controller.js';

/** Registers the 'AUDIT' export source: the audit log with the same filters as the on-screen list. */
@Injectable()
export class AuditExportSource implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exportsService: ExportsService,
  ) {}

  onModuleInit() {
    this.exportsService.registerSource('AUDIT', async (params) => {
      const raw = { ...((params.filters as Record<string, unknown>) ?? {}) };
      for (const k of Object.keys(raw)) if (raw[k] === '' || raw[k] === null) delete raw[k];
      const q = auditQuery.parse({ ...raw, page: 1, pageSize: 200 });
      const where = auditWhere(q);
      const rows: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      for (;;) {
        const batch = await this.prisma.auditLog.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 5000, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
        if (!batch.length) break;
        for (const e of batch) {
          rows.push({
            at: e.at.toISOString(),
            user: e.userName ?? 'Unknown',
            role: e.userRole,
            action: e.action,
            module: e.module,
            recordType: e.recordType,
            record: e.recordLabel ?? e.recordId,
            details: e.details,
            before: e.before === null ? null : JSON.stringify(e.before),
            after: e.after === null ? null : JSON.stringify(e.after),
            ip: e.ip,
            device: e.userAgent ? describeAgent(e.userAgent) : null,
            id: e.id,
          });
        }
        cursor = batch[batch.length - 1]!.id;
      }
      return [
        {
          name: 'Audit log',
          columns: [
            { key: 'at', header: 'Time (UTC)', width: 22 },
            { key: 'user', header: 'User', width: 22 },
            { key: 'role', header: 'Role', width: 20 },
            { key: 'action', header: 'Action', width: 20 },
            { key: 'module', header: 'Module' },
            { key: 'recordType', header: 'Record type' },
            { key: 'record', header: 'Record', width: 30 },
            { key: 'details', header: 'Details', width: 40 },
            { key: 'before', header: 'Before', width: 40 },
            { key: 'after', header: 'After', width: 40 },
            { key: 'ip', header: 'IP' },
            { key: 'device', header: 'Device', width: 20 },
            { key: 'id', header: 'Entry ID', width: 38 },
          ],
          rows,
        },
      ];
    });
  }
}
