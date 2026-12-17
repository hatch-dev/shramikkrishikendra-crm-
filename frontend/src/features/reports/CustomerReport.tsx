import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type Page } from '@/lib/api';
import { money, num } from '@/lib/format';
import { BarList, Card, CardBody, CardHeader, ErrorState, KpiCard, LoadingRows, Pagination, Skeleton } from '@/components/ui';
import { ExportButtons, ReportTable, SectionHeading, filterQuery, type ReportFilters } from './shared';

interface CustomerReportData {
  rules: { inactiveDays: number; highValueThreshold: number; newDefinition: string };
  kpis: { totalCustomers: number; newCustomers: number; repeatCustomers: number; inactiveCustomers: number; highValueCustomers: number };
  distribution: Page<{ state: string; district: string; customers: number; new: number; repeat: number; inactive: number }>;
  orderBuckets: { key: string; label: string; customers: number }[];
}

export function CustomerReport({ filters, page, pageSize, onPage }: { filters: ReportFilters; page: number; pageSize: number; onPage: (p: { page?: number; pageSize?: number }) => void }) {
  const q = useQuery({
    queryKey: ['reports', 'customers', filters, page, pageSize],
    queryFn: () => api<CustomerReportData>('/reports/customers', { query: { ...filterQuery(filters), page, pageSize } }),
    placeholderData: keepPreviousData,
  });
  const d = q.data;

  return (
    <section aria-labelledby="customer-reports">
      <SectionHeading title="Customer reports" subtitle="New, repeat, inactive and high-value customers, and where they are." />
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
                <KpiCard label="New customers" value={num(d.kpis.newCustomers)} sub="First order in the selected period" />
                <KpiCard label="Repeat customers" value={num(d.kpis.repeatCustomers)} sub="2+ orders" />
                <KpiCard label="Inactive" value={num(d.kpis.inactiveCustomers)} sub={`No order in ${d.rules.inactiveDays} days`} />
                <KpiCard label="High-value" value={num(d.kpis.highValueCustomers)} sub={`Lifetime spend ≥ ${money(d.rules.highValueThreshold)}`} />
              </>
            )}
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
            <Card className="min-w-0">
              <CardHeader title="State and district distribution" action={<ExportButtons report="customers.distribution" filters={filters} />} />
              <CardBody className="pb-2">
                {!d ? (
                  <LoadingRows rows={5} cols={6} />
                ) : (
                  <>
                    <ReportTable
                      rows={d.distribution.items}
                      rowKey={(r) => `${r.state}|${r.district}`}
                      minWidth={560}
                      cols={[
                        { header: 'State', cell: (r) => r.state },
                        { header: 'District', cell: (r) => r.district },
                        { header: 'Customers', align: 'right', cell: (r) => num(r.customers) },
                        { header: 'New', align: 'right', cell: (r) => num(r.new) },
                        { header: 'Repeat', align: 'right', cell: (r) => num(r.repeat) },
                        { header: 'Inactive', align: 'right', cell: (r) => num(r.inactive) },
                      ]}
                    />
                    {d.distribution.total > 0 && (
                      <Pagination
                        page={d.distribution.page}
                        pageSize={d.distribution.pageSize}
                        total={d.distribution.total}
                        label="districts"
                        onPage={(p) => onPage({ page: p })}
                        onPageSize={(n) => onPage({ pageSize: n, page: 1 })}
                      />
                    )}
                  </>
                )}
              </CardBody>
            </Card>
            <Card className="min-w-0 self-start">
              <CardHeader title="Customers by order count" action={<ExportButtons report="customers.orderBuckets" filters={filters} />} />
              <CardBody>{!d ? <LoadingRows rows={4} cols={2} /> : <BarList rows={d.orderBuckets.map((b) => ({ label: b.label, value: b.customers }))} />}</CardBody>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}
