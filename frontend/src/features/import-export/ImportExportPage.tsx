import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Upload } from 'lucide-react';
import { P, useCan } from '@/lib/auth';
import { Button, PageHeader, Tabs } from '@/components/ui';
import { ExportsTab } from './ExportsTab';
import { ImportsTab } from './ImportsTab';
import { SyncTab } from './SyncTab';

type Tab = 'sync' | 'imports' | 'exports';

export function ImportExportPage() {
  const can = useCan();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const showSync = can(P.ORDERS_VIEW);
  const fallback: Tab = showSync ? 'sync' : 'imports';
  const tab = ((['sync', 'imports', 'exports'] as const).find((t) => t === String(search.tab) && (t !== 'sync' || showSync)) ?? fallback) as Tab;

  return (
    <div>
      <PageHeader
        title="Import / Export"
        subtitle="Excel imports, WooCommerce synchronisation and data exports in one place."
        actions={
          <Button variant="primary" asChild>
            <Link to="/import-export/import/new">
              <Upload />
              New Excel / CSV import
            </Link>
          </Button>
        }
      />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={(v) => navigate({ to: '/import-export', search: (v === fallback ? {} : { tab: v }) as never, replace: true })}
        items={[...(showSync ? [{ value: 'sync' as const, label: 'WooCommerce sync' }] : []), { value: 'imports' as const, label: 'Excel / CSV imports' }, { value: 'exports' as const, label: 'Exports' }]}
      />
      {tab === 'sync' && <SyncTab />}
      {tab === 'imports' && <ImportsTab />}
      {tab === 'exports' && <ExportsTab />}
    </div>
  );
}
