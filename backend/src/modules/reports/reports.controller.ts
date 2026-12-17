import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { REPORT_TABLES, ReportsService, reportFilters } from './reports.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ApiZodQuery, ZodPipe, pageQuery } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const customerQuery = reportFilters.extend(pageQuery);
const exportBody = z.object({
  report: z.enum(['all', ...REPORT_TABLES]).default('all'),
  filters: z.record(z.string(), z.unknown()).default({}),
  format: z.enum(['CSV', 'XLSX']).default('XLSX'),
});

const TITLES: Record<string, string> = {
  all: 'All reports',
  'customers.summary': 'Customer report summary',
  'customers.distribution': 'State and district distribution',
  'customers.orderBuckets': 'Customers by order count',
  'sales.summary': 'Sales report summary',
  'sales.monthly': 'Monthly sales',
  'sales.byProduct': 'Sales by product',
  'sales.byState': 'Sales by state',
  'sales.byCategory': 'Sales by category',
  'sales.topCustomers': 'Customer lifetime spend',
  'campaigns.delivery': 'Campaign delivery performance',
  'campaigns.failures': 'Campaign failure reasons',
  'campaigns.activity': 'Campaign activity by date',
};

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exportsService: ExportsService,
  ) {}

  @Get('customers')
  @RequirePermissions(PERMISSIONS.REPORTS_VIEW)
  @ApiZodQuery(customerQuery)
  @ApiOperation({ summary: 'New, repeat, inactive and high-value customers; state/district distribution; customers by order count.' })
  customers(@Query(new ZodPipe(customerQuery)) q: z.infer<typeof customerQuery>) {
    return this.reports.customerReport(q);
  }

  @Get('sales')
  @RequirePermissions(PERMISSIONS.REPORTS_VIEW)
  @ApiZodQuery(reportFilters)
  @ApiOperation({ summary: 'Sales value, orders, AOV, monthly sales, by product / state / category, lifetime spend. Uses the agreed status and refund rules.' })
  sales(@Query(new ZodPipe(reportFilters)) q: z.infer<typeof reportFilters>) {
    return this.reports.salesReport(q);
  }

  @Get('campaigns')
  @RequirePermissions(PERMISSIONS.REPORTS_VIEW)
  @ApiZodQuery(reportFilters)
  @ApiOperation({ summary: 'Audience counts, delivery performance, failure reasons and delivered messages per day.' })
  campaigns(@Query(new ZodPipe(reportFilters)) q: z.infer<typeof reportFilters>) {
    return this.reports.campaignReport(q);
  }

  @Post('export')
  @RequirePermissions(PERMISSIONS.REPORTS_VIEW, PERMISSIONS.DATA_EXPORT)
  @ApiZodBody(exportBody)
  @ApiOperation({ summary: 'Export one report table or all reports (one workbook, a sheet per table) as a background job.' })
  export(@Body(new ZodPipe(exportBody)) body: z.infer<typeof exportBody>, @CurrentUser() actor: Actor) {
    const format = body.report === 'all' ? 'XLSX' : body.format;
    reportFilters.parse(body.filters);
    return this.exportsService.request(actor, { kind: 'REPORT', format, params: { report: body.report, filters: body.filters }, description: TITLES[body.report] ?? 'Report' });
  }
}
