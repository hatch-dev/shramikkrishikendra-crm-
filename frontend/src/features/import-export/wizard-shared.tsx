import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, X } from 'lucide-react';
import { api } from '@/lib/api';
import { num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Button, Card, toast } from '@/components/ui';
import type { ImportJob } from './types';

export const STEPS = ['Upload', 'Map columns', 'Validate', 'Duplicates and consent', 'Import'];
export const NOT_STARTED = ['UPLOADED', 'VALIDATED'];
export const ACTIVE = ['QUEUED', 'RUNNING'];

export function useSetJob() {
  const qc = useQueryClient();
  return (job: ImportJob) => {
    qc.setQueryData(['import', job.id], (prev: ImportJob | undefined) => ({ ...job, mappingSource: job.mappingSource ?? prev?.mappingSource }));
    void qc.invalidateQueries({ queryKey: ['imports'] });
  };
}

export function StepCard({ n, title, children, footer }: { n: number; title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card>
      <div className="flex items-center justify-between gap-3 px-5 pt-4">
        <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
          <span className="flex size-7 items-center justify-center rounded-full bg-brand text-[13px] font-bold text-text">{n}</span>
          {title}
        </h2>
        <span className="text-[12.5px] text-muted">
          Step {n} of {STEPS.length}
        </span>
      </div>
      <div className="px-5 pb-5 pt-4">{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-4">{footer}</div>}
    </Card>
  );
}

export function FileLine({ job }: { job: ImportJob }) {
  const navigate = useNavigate();
  const setJob = useSetJob();
  const remove = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${job.id}/cancel`, { body: {} }),
    onSuccess: (j) => {
      setJob(j);
      navigate({ to: '/import-export/import/new', replace: true });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
      <FileSpreadsheet className="size-4 text-green" aria-hidden />
      <span className="font-semibold">{job.fileName}</span>
      <span className="text-muted">
        · {num(job.totalRows)} rows{job.sheetName ? ` · ${job.sheetName}` : ''}
      </span>
      {NOT_STARTED.includes(job.status) && (
        <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()}>
          <X />
          Remove
        </Button>
      )}
    </div>
  );
}
