import { BadRequestException, Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { SECRET_FIELDS, SETTINGS_SECTIONS, SettingsService, settingsSchemas, type SettingsSection } from './settings.service.js';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
  ) {}

  private section(s: string): SettingsSection {
    if (!SETTINGS_SECTIONS.includes(s as SettingsSection)) throw new BadRequestException(`Unknown settings section "${s}"`);
    return s as SettingsSection;
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'All settings sections (secrets masked).' })
  async all() {
    const out: Record<string, unknown> = {};
    for (const s of SETTINGS_SECTIONS) out[s] = await this.settings.getForDisplay(s);
    return out;
  }

  /** Non-secret rules every signed-in user needs (report rules, thresholds). */
  @Get('public/rules')
  @ApiOperation({ summary: 'Report rules and thresholds used across screens.' })
  async rules() {
    const reports = await this.settings.get('reports');
    const security = await this.settings.get('security');
    return { reports, security: { inactivityMinutes: security.inactivityMinutes, minPasswordLength: security.minPasswordLength } };
  }

  @Get(':section')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async get(@Param('section') section: string) {
    return this.settings.getForDisplay(this.section(section));
  }

  @Put(':section')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Update a settings section. Every change is audited.' })
  async update(@Param('section') section: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: Actor) {
    const s = this.section(section);
    // A secret field may be sent as null to clear it; validate everything else.
    const secretFields = SECRET_FIELDS[s] ?? [];
    const toValidate = Object.fromEntries(Object.entries(body ?? {}).filter(([k, v]) => !(v === null && secretFields.includes(k))));
    const partial = settingsSchemas[s].partial().safeParse(toValidate);
    if (!partial.success) {
      throw new BadRequestException({ message: 'Validation failed', errors: partial.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    const before = s === 'reports' ? await this.settings.get('reports') : null;
    const result = await this.settings.update(s, body ?? {}, actor);
    // Customer purchase stats (total spend, order count) depend on which statuses count as sales.
    if (before) {
      const after = await this.settings.get('reports');
      if (JSON.stringify([...before.salesStatuses].sort()) !== JSON.stringify([...after.salesStatuses].sort())) {
        await this.queue.add(QUEUES.MAINTENANCE, 'recompute-all-stats', {}, { jobId: `recompute-all-stats-${Date.now()}` });
      }
    }
    return result;
  }
}
