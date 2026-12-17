import { useMemo, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { date, money, moneyShort, num } from '@/lib/format';
import { CHART, Card, CardBody, CardHeader, EChart, EmptyState, ErrorState, KpiCard, LoadingRows, Select, Skeleton } from '@/components/ui';
import { ExportButtons, ReportTable, SectionHeading, filterQuery, type ReportFilters } from './shared';

interface SalesReportData {
  rules: { salesStatuses: string[]; refundMode: 'REFUND_MONTH' | 'ORIGINAL_MONTH' };
  kpis: { salesValue: number; orders: number; averageOrderValue: number; averageLifetimeSpend: number };
  monthly: { month: string; label: string; sales: number; orders: number }[];
  byProduct: { productId: string | null; name: string; category: string | null; variations: number; orders: number; units: number; sales: number }[];
  byState: { state: string; orders: number; sales: number; aov: number }[];
  byCategory: { category: string; orders: number; units: number; sales: number; share: number }[];
  topCustomers: { id: string; code: string; fullName: string; state: string | null; district: string | null; orders: number; lifetimeSpend: number; lastOrderAt: string | null }[];
}

function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function SalesReport({ filters }: { filters: ReportFilters }) {
  const [measure, setMeasure] = useState<'sales' | 'orders'>('sales');
  const q = useQuery({ queryKey: ['reports', 'sales', filters], queryFn: () => api<SalesReportData>('/reports/sales', { query: filterQuery(filters) }) });
  const d = q.data;

  const option = useMemo(() => {
    const rows = d?.monthly ?? [];
    const multiYear = new Set(rows.map((r) => r.month.slice(0, 4))).size > 1;
    const labels = rows.map((r) => (multiYear ? `${r.label} ${r.month.slice(2, 4)}` : r.label));
    return {
      grid: { left: 56, right: 12, top: 16, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        formatter: (p: { dataIndex: number }[]) => {
          const r = rows[p[0]!.dataIndex]!;
          return `<b>${labels[p[0]!.dataIndex]}</b><br/>Sales ${money(r.sales)}<br/>${num(r.orders)} orders`;
        },
      },
      xAxis: { type: 'category', data: labels, axisTick: { show: false }, axisLine: { lineStyle: { color: CHART.line } } },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: CHART.line } },
        axisLabel: { formatter: (v: number) => (measure === 'sales' ? `₹${Math.round(v / 1e5)}L` : num(v)) },
      },
      series: [{ type: 'bar', barMaxWidth: 48, itemStyle: { color: CHART.green, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => (measure === 'sales' ? r.sales : r.orders)) }],
    };
  }, [d, measure]);

  const last = d?.monthly[d.monthly.length - 1];
  const mtd = last && last.month === currentMonthKey() ? ` ${last.label} is month to date.` : '';
  const refundNote = d?.rules.refundMode === 'REFUND_MONTH' ? 'Net of each order’s own refunds (the headline figure deducts refunds in the month they were issued, so totals can differ).' : 'Net of each order’s own refunds.';

  return (
    <section aria-labelledby="sales-reports">
      <SectionHeading title="Sales reports" subtitle="Monthly orders and sales, performance by state, product and category, order value and lifetime spend." />
      {q.isError ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {!d ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="card flex flex-col gap-3 p-4">
                  <Skeleton className="w-24" />
                  <Skeleton className="h-6 w-20" />
                </div>
              ))
            ) : (
              <>
                <KpiCard label="Sales value" value={moneyShort(d.kpis.salesValue)} />
                <KpiCard label="Orders" value={num(d.kpis.orders)} />
                <KpiCard label="Average order value" value={money(d.kpis.averageOrderValue)} />
                <KpiCard label="Avg lifetime spend" value={money(d.kpis.averageLifetimeSpend)} sub="per customer with orders" />
              </>
            )}
          </div>

          <Card className="mt-4">
            <CardHeader
              title="Monthly sales"
              action={
                <>
                  <Select aria-label="Measure" value={measure} onChange={(e) => setMeasure(e.target.value as 'sales' | 'orders')} className="w-36">
                    <option value="sales">Sales value</option>
                    <option value="orders">Order count</option>
                  </Select>
                  <ExportButtons report="sales.monthly" filters={filters} />
                </>
              }
            />
            <CardBody className="pt-2">
              {!d ? (
                <Skeleton className="h-[280px] w-full" />
              ) : d.monthly.every((m) => !m.orders && !m.sales) ? (
                <EmptyState title="No sales in this date range">Pick a wider range or clear filters. Orders appear once WooCommerce is syncing.</EmptyState>
              ) : (
                <EChart option={option} height={280} ariaLabel={measure === 'sales' ? 'Sales value by month' : 'Orders by month'} />
              )}
              <p className="mt-2 text-[12.5px] text-muted">
                {measure === 'sales' ? '₹ lakh.' : 'Orders per month.'}
                {mtd} Toggle to show {measure === 'sales' ? 'order count' : 'sales value'}.
              </p>
            </CardBody>
          </Card>

          <Card className="mt-4">
            <CardHeader title="By product" action={<ExportButtons report="sales.byProduct" filters={filters} />} />
            <CardBody>
              {!d ? (
                <LoadingRows rows={5} cols={5} />
              ) : (
                <ReportTable
                  rows={d.byProduct}
                  rowKey={(r, i) => r.productId ?? `${r.name}-${i}`}
                  cols={[
                    {
                      header: 'Product',
                      cell: (r) => (
                        <div>
                          <div className="font-semibold">{r.name}</div>
                          {r.variations > 0 && <div className="text-[12.5px] text-muted">{num(r.variations)} variation{r.variations === 1 ? '' : 's'}</div>}
                        </div>
                      ),
                    },
                    { header: 'Category', cell: (r) => r.category ?? '–' },
                    { header: 'Orders', align: 'right', cell: (r) => num(r.orders) },
                    { header: 'Units', align: 'right', cell: (r) => num(r.units) },
                    { header: 'Sales', align: 'right', cell: (r) => moneyShort(r.sales) },
                  ]}
                />
              )}
              <p className="mt-2 text-[12.5px] text-muted">Line-item values before refunds and shipping.</p>
            </CardBody>
          </Card>

          <Card className="mt-4">
            <CardHeader title="By state and category" />
            <CardBody>
              {!d ? (
                <LoadingRows rows={4} cols={4} />
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="min-w-0">
                    <SubHeading title="By state">
                      <ExportButtons report="sales.byState" filters={filters} />
                    </SubHeading>
                    <ReportTable
                      rows={d.byState}
                      rowKey={(r) => r.state}
                      minWidth={320}
                      cols={[
                        { header: 'State', cell: (r) => r.state },
                        { header: 'Sales', align: 'right', cell: (r) => moneyShort(r.sales) },
                        { header: 'AOV', align: 'right', cell: (r) => money(r.aov) },
                      ]}
                    />
                    <p className="mt-2 text-[12.5px] text-muted">{refundNote}</p>
                  </div>
                  <div className="min-w-0">
                    <SubHeading title="By category">
                      <ExportButtons report="sales.byCategory" filters={filters} />
                    </SubHeading>
                    <ReportTable
                      rows={d.byCategory}
                      rowKey={(r) => r.category}
                      minWidth={320}
                      cols={[
                        { header: 'Category', cell: (r) => r.category },
                        { header: 'Sales', align: 'right', cell: (r) => moneyShort(r.sales) },
                        { header: 'Share', align: 'right', cell: (r) => `${r.share}%` },
                      ]}
                    />
                    <p className="mt-2 text-[12.5px] text-muted">Line-item values before refunds and shipping.</p>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>

          <Card className="mt-4">
            <CardHeader title="Customer lifetime spend" subtitle="Top customers by lifetime spend" action={<ExportButtons report="sales.topCustomers" filters={filters} />} />
            <CardBody>
              {!d ? (
                <LoadingRows rows={5} cols={5} />
              ) : (
                <ReportTable
                  rows={d.topCustomers}
                  rowKey={(r) => r.id}
                  cols={[
                    {
                      header: 'Customer',
                      cell: (r) => (
                        <Link to="/customers/$customerId" params={{ customerId: r.id }} className="link">
                          {r.fullName}
                        </Link>
                      ),
                    },
                    { header: 'State', cell: (r) => r.state ?? '–' },
                    { header: 'Orders', align: 'right', cell: (r) => num(r.orders) },
                    { header: 'Lifetime spend', align: 'right', cell: (r) => money(r.lifetimeSpend) },
                    { header: 'Last purchase', cell: (r) => date(r.lastOrderAt) },
                  ]}
                />
              )}
              <p className="mt-2 text-[12.5px] text-muted">Ranked on lifetime figures, not only the selected period. Location and source filters apply.</p>
            </CardBody>
          </Card>
        </>
      )}
    </section>
  );
}

function SubHeading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-label font-semibold">{title}</h3>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
