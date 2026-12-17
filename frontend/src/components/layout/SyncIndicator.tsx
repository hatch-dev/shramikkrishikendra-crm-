import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw, Unplug } from 'lucide-react';
import { api } from '@/lib/api';
import { useSyncStatus } from '@/lib/queries';
import { ago } from '@/lib/format';
import { Tooltip } from '@/components/ui';

function lastActivity(s: Record<string, any>): string | null {
  return s.lastSyncAt ?? s.lastWebhook?.at ?? s.lastWebhookAt ?? s.lastEventAt ?? s.lastReconciliation?.finishedAt ?? null;
}

/** "WooCommerce synced 2 min ago" — or an honest "not connected" when no credentials exist. */
export function SyncIndicator() {
  const { data, isError } = useSyncStatus();
  if (isError || !data) return null;
  const s = data as Record<string, any>;
  if (!s.configured) {
    return (
      <Tooltip content="Add the store URL and read-only API keys in Settings › WooCommerce to start syncing orders.">
        <Link to="/settings" search={{ section: 'woocommerce' } as never} className="hidden items-center gap-1.5 text-[12.5px] font-medium text-muted hover:text-text md:flex">
          <Unplug className="size-4" />
          WooCommerce not connected
        </Link>
      </Tooltip>
    );
  }
  const at = lastActivity(s);
  const problem = s.healthy === false || (s.failed24h ?? 0) > 0;
  return (
    <Link to="/import-export" className={`hidden items-center gap-1.5 text-[12.5px] font-semibold md:flex ${problem ? 'text-danger' : 'text-green'}`}>
      {problem ? <AlertTriangle className="size-4" /> : <RefreshCw className="size-4" />}
      {problem && s.healthy === false ? 'WooCommerce sync problem' : at ? `WooCommerce synced ${ago(at)}` : 'WooCommerce connected'}
    </Link>
  );
}

export function SampleDataPill() {
  const { data } = useQuery({ queryKey: ['health'], queryFn: () => api<{ sampleData?: boolean }>('/health'), staleTime: 5 * 60_000 });
  if (!data?.sampleData) return null;
  return (
    <Tooltip content="Development sample data is loaded. Remove it with: npm run db:seed:sample -- --clear">
      <span className="hidden rounded-full bg-grey-tint px-2.5 py-1 text-[12px] font-medium text-muted sm:inline">Sample data for layout only</span>
    </Tooltip>
  );
}
