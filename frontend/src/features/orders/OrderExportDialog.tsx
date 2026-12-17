import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Dialog, RadioCard, toast } from '@/components/ui';

/** Export the orders matching the current filters. The file is built in the background. */
export function OrderExportDialog({ open, onOpenChange, filters, count }: { open: boolean; onOpenChange: (v: boolean) => void; filters: Record<string, unknown>; count: number }) {
  const [format, setFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const run = useMutation({
    mutationFn: () => api<{ id: string; message: string }>('/orders/export', { body: { filters, format, count } }),
    onSuccess: (r) => {
      toast.success(r.message);
      onOpenChange(false);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) run.reset();
        onOpenChange(v);
      }}
      size="sm"
      title={`Export ${num(count)} order${count === 1 ? '' : 's'}`}
      description={
        <>
          Exports contain personal data. The file link expires in 24 hours and this export is recorded in the audit log. Download it from{' '}
          <Link to="/import-export" search={{ tab: 'exports' } as never} className="link">
            Import / Export › Exports
          </Link>
          .
        </>
      }
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={run.isPending} disabled={count === 0} onClick={() => run.mutate()}>
            Start export
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="mb-2 text-label font-semibold">Format</legend>
        <div className="grid grid-cols-2 gap-2">
          <RadioCard name="order-export-format" value="XLSX" checked={format === "XLSX"} onChange={() => setFormat("XLSX")} label="Excel (.xlsx)" />
          <RadioCard name="order-export-format" value="CSV" checked={format === "CSV"} onChange={() => setFormat("CSV")} label="CSV" />
        </div>
      </fieldset>
      {run.isError && (
        <Banner tone="danger" className="mt-3">
          {errorMessage(run.error, 'Export failed. Try again or contact an administrator.')}
        </Banner>
      )}
    </Dialog>
  );
}
