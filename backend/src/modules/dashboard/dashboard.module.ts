import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { DashboardService, dashboardQuery } from './dashboard.service.js';
import { ReportsModule } from '../reports/reports.module.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodQuery, ZodPipe } from '../../common/zod.js';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.DASHBOARD_VIEW)
  @ApiZodQuery(dashboardQuery)
  @ApiOperation({ summary: 'KPIs, sales trend, customers by source and state, recent orders, campaign activity and top products for a date range (default last 30 days).' })
  get(@Query(new ZodPipe(dashboardQuery)) q: z.infer<typeof dashboardQuery>) {
    return this.dashboard.get(q);
  }
}

@Module({ imports: [ReportsModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
