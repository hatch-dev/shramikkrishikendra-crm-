import { Controller, Get, Module } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/permissions.js';
import { PrismaService } from '../../common/prisma.service.js';
import { QueueService } from '../../queue/queue.service.js';

@ApiTags('Health')
@Controller('health')
class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  @Public()
  @Get()
  async health() {
    let db = 'ok';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      db = 'down';
    }
    const sample = db === 'ok' ? await this.prisma.setting.findUnique({ where: { key: 'sample_data' } }).catch(() => null) : null;
    return { status: db === 'ok' ? 'ok' : 'degraded', database: db, queue: await this.queue.getMode(), sampleData: Boolean(sample), time: new Date() };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
