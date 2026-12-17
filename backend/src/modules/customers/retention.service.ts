import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { ErasureService } from './erasure.service.js';

const ERASED_REASON = 'Personal data erased';

function monthsAgo(n: number, now = new Date()) {
  const d = new Date(now);
  d.setMonth(d.getMonth() - n);
  return d;
}

/**
 * Applies Settings › Data retention every night:
 *  - archived customers older than the configured period are anonymised (orders kept, personal fields removed);
 *  - audit entries older than the configured period are purged (the only path the append-only trigger allows).
 * Export-file expiry is handled by ExportsService.
 */
@Injectable()
export class RetentionService implements OnModuleInit {
  private readonly logger = new Logger('Retention');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
    private readonly erasure: ErasureService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.MAINTENANCE, 'retention', () => this.run());
    this.queue.schedule('daily-retention', QUEUES.MAINTENANCE, 'retention', '30 3 * * *');
  }

  async run(now = new Date()) {
    const r = await this.settings.get('retention');
    let erased = 0;
    if (r.archivedCustomerDeleteMonths > 0) {
      const cutoff = monthsAgo(r.archivedCustomerDeleteMonths, now);
      const due = await this.prisma.customer.findMany({
        where: { status: 'ARCHIVED', archivedAt: { lt: cutoff }, OR: [{ archiveReason: null }, { archiveReason: { not: ERASED_REASON } }] },
        select: { id: true, code: true },
        take: 500,
      });
      for (const c of due) {
        await this.erasure.anonymise(c.id, c.code, null, `Retention: archived for more than ${r.archivedCustomerDeleteMonths} months`);
        erased++;
      }
    }

    const auditCutoff = monthsAgo(r.auditKeepMonths, now);
    const purged = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.audit_purge', 'on', true)`;
      const res = await tx.auditLog.deleteMany({ where: { at: { lt: auditCutoff } } });
      return res.count;
    });

    if (erased || purged) {
      await this.audit.log(null, {
        action: 'Retention applied',
        module: 'Settings',
        recordType: 'Retention',
        details: `${erased} archived customer(s) anonymised; ${purged} audit entr${purged === 1 ? 'y' : 'ies'} older than ${r.auditKeepMonths} months removed`,
      });
      this.logger.log(`Retention: ${erased} customer(s) anonymised, ${purged} audit entries purged`);
    }
    return { erased, auditPurged: purged };
  }
}
