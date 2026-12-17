import { useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { ApiError, api, downloadAuthed } from '@/lib/api';
import { num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Card, Checkbox, ConfirmDialog, ErrorState, LoadingRows, PageHeader, Select, Stepper, toast } from '@/components/ui';
import { OptionsStep, RunStep, ValidateStep } from './ImportSteps';
import { ACTIVE, FileLine, NOT_STARTED, STEPS, StepCard, useSetJob } from './wizard-shared';
import type { ImportFields, ImportJob } from './types';

const MAX_BYTES = 25 * 1024 * 1024;

export function useImportJob(id: string | undefined) {
  return useQuery({
    queryKey: ['import', id],
    queryFn: () => api<ImportJob>(`/imports/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data && ACTIVE.includes(q.state.data.status) ? 1500 : false),
  });
}

export function ImportWizardPage() {
  const { importId } = useParams({ strict: false }) as { importId?: string };
  // A fresh wizard per import, so local step state never leaks between files.
  return <Wizard key={importId ?? 'new'} importId={importId} />;
}

function derivedStep(job: ImportJob | undefined, importId: string | undefined) {
  if (!importId) return 0;
  if (!job) return 1;
  if (job.status === 'UPLOADED') return 1;
  if (job.status === 'VALIDATED') return 2;
  return 4;
}

function Wizard({ importId }: { importId?: string }) {
  const navigate = useNavigate();
  const q = useImportJob(importId);
  const job = q.data;
  const [step, setStep] = useState<number | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const setJob = useSetJob();
  const current = job && !NOT_STARTED.includes(job.status) ? 4 : (step ?? derivedStep(job, importId));

  const cancel = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${importId}/cancel`, { body: {} }),
    onSuccess: (j) => {
      setJob(j);
      toast.success('Import cancelled');
      navigate({ to: '/import-export', search: { tab: 'imports' } as never });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const cancellable = !job || NOT_STARTED.includes(job.status) || ACTIVE.includes(job.status) || job.status === 'FAILED';
  const onCancelClick = () => {
    if (!job) navigate({ to: '/import-export', search: { tab: 'imports' } as never });
    else setConfirmCancel(true);
  };

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Import / Export', to: '/import-export' }, { label: job ? `Batch #${job.batchNo}` : 'New import' }]}
        title="Import customers from Excel / CSV"
        subtitle="Existing records are never overwritten unless the agreed matching and update rules allow it."
        actions={
          cancellable ? (
            <Button variant="ghost" onClick={onCancelClick}>
              Cancel import
            </Button>
          ) : (
            <Button variant="ghost" asChild>
              <Link to="/import-export" search={{ tab: 'imports' } as never}>
                Back to imports
              </Link>
            </Button>
          )
        }
      />
      <Card className="mb-5 px-4 py-3">
        <Stepper steps={STEPS} current={current} onStep={job && NOT_STARTED.includes(job.status) ? (i) => i >= 1 && setStep(i) : undefined} />
      </Card>

      {importId && q.isError ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : importId && !job ? (
        <Card className="p-5">
          <LoadingRows rows={6} cols={3} />
        </Card>
      ) : current === 0 ? (
        <UploadStep />
      ) : current === 1 && job ? (
        <MapStep job={job} onDone={() => setStep(2)} />
      ) : current === 2 && job ? (
        <ValidateStep job={job} onBack={() => setStep(1)} onNext={() => setStep(3)} />
      ) : current === 3 && job ? (
        <OptionsStep job={job} onBack={() => setStep(2)} onNext={() => setStep(4)} />
      ) : job ? (
        <RunStep job={job} onBack={NOT_STARTED.includes(job.status) ? () => setStep(3) : undefined} />
      ) : null}

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this import?"
        description={
          job && ACTIVE.includes(job.status)
            ? `Rows already saved (${num(job.createdCount + job.updatedCount)} created or updated) stay in the CRM. The remaining rows are not imported.`
            : 'Nothing has been imported from this file. You can upload it again later.'
        }
        confirmLabel="Cancel import"
        cancelLabel="Keep import"
        onConfirm={() => cancel.mutateAsync()}
      />
    </div>
  );
}

const UPLOAD_TITLES: Record<string, string> = { WRONG_FILE_TYPE: 'Wrong file type', NO_ROWS: 'Empty file', EMPTY_FILE: 'Empty file', FILE_TOO_LARGE: 'File too large', TOO_MANY_ROWS: 'Too many rows', UNREADABLE_FILE: 'Could not read the file' };

function UploadStep() {
  const navigate = useNavigate();
  const setJob = useSetJob();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api<ImportJob>('/imports', { method: 'POST', body: fd });
    },
    onSuccess: (job) => {
      setJob(job);
      navigate({ to: '/import-export/import/$importId', params: { importId: job.id }, replace: true });
    },
    onError: (e) => {
      setFileName(null);
      setError({ title: (e instanceof ApiError && e.code && UPLOAD_TITLES[e.code]) || 'Upload failed', message: errorMessage(e) });
    },
  });

  const pick = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const ext = (file.name.split('.').pop() ?? '').toLowerCase();
    if (!['xlsx', 'csv'].includes(ext) || !file.name.includes('.')) {
      setError({ title: 'Wrong file type', message: `This file is a .${file.name.includes('.') ? ext : 'unknown'} file. Upload XLSX or CSV.` });
      return;
    }
    if (file.size === 0) {
      setError({ title: 'Empty file', message: 'The file has no data rows under the header row.' });
      return;
    }
    if (file.size > MAX_BYTES) {
      setError({ title: 'File too large', message: 'The file is larger than the 25 MB limit. Split it into smaller files.' });
      return;
    }
    setFileName(file.name);
    upload.mutate(file);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    pick(e.dataTransfer.files[0]);
  };

  return (
    <StepCard n={1} title="Upload file">
      {error && (
        <Banner tone="danger" title={error.title} className="mb-4">
          {error.message}
        </Banner>
      )}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
        className={cn('flex flex-col items-center justify-center gap-2 rounded-[12px] border-2 border-dashed px-6 py-10 text-center transition-colors', drag ? 'border-brand bg-brand-tint/40' : 'border-line bg-canvas/40')}
      >
        <Upload className="size-6 text-muted" aria-hidden />
        <p className="text-[15px] font-semibold">{upload.isPending ? `Uploading and reading ${fileName ?? 'file'}…` : 'Drag an XLSX or CSV file here'}</p>
        {!upload.isPending && <p className="text-[13px] text-muted">or</p>}
        <Button onClick={() => input.current?.click()} loading={upload.isPending} loadingText="Reading file…">
          Choose file
        </Button>
        <input
          ref={input}
          type="file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          className="sr-only"
          aria-label="Choose an XLSX or CSV file"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <p className="mt-1 text-[12.5px] text-muted">Maximum size: 25 MB (up to 100,000 rows). First row must hold column names.</p>
      </div>
      <div className="mt-4 flex justify-end">
        <Button size="sm" onClick={() => downloadAuthed('/imports/template', 'shramik_crm_customer_import_template.xlsx').catch((e) => toast.error(errorMessage(e)))}>
          <Download />
          Download standard template
        </Button>
      </div>
    </StepCard>
  );
}

function MapStep({ job, onDone }: { job: ImportJob; onDone: () => void }) {
  const setJob = useSetJob();
  const fields = useQuery({ queryKey: ['import-fields'], queryFn: () => api<ImportFields>('/imports/fields'), staleTime: 5 * 60_000 });
  const [mapping, setMapping] = useState<Record<string, string>>(() => Object.fromEntries(job.headers.map((h) => [h, job.mapping[h] ?? 'ignore'])));
  const [save, setSave] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const labelOf = (key: string) => fields.data?.fields.find((f) => f.key === key)?.label ?? fields.data?.customFields.find((f) => f.key === key)?.label ?? key;
  const targets = Object.values(mapping).filter((t) => t !== 'ignore');
  const problems: string[] = [];
  if (!targets.includes('mobile')) problems.push('Mobile must be mapped before you can continue.');
  if (!targets.includes('fullName')) problems.push('Full name must be mapped before you can continue.');
  const seen = new Set<string>();
  for (const t of targets) {
    if (t === 'note' || t === 'tags') continue;
    if (seen.has(t)) problems.push(`Two columns are mapped to the same field (${labelOf(t)}).`);
    seen.add(t);
  }

  const run = useMutation({
    mutationFn: async () => {
      await api<ImportJob>(`/imports/${job.id}/mapping`, { method: 'PUT', body: { mapping, saveMapping: save } });
      return api<ImportJob>(`/imports/${job.id}/validate`, { body: {} });
    },
    onSuccess: (j) => {
      setJob(j);
      onDone();
    },
    onError: (e) => setApiError(errorMessage(e)),
  });

  return (
    <StepCard
      n={2}
      title="Map columns"
      footer={
        <>
          <Checkbox checked={save} onCheckedChange={(v) => setSave(Boolean(v))} label="Save this mapping for future files with the same columns" />
          <Button
            variant="primary"
            loading={run.isPending}
            loadingText="Validating rows…"
            onClick={() => {
              setTouched(true);
              setApiError(null);
              if (!problems.length) run.mutate();
            }}
          >
            Continue to validation
          </Button>
        </>
      }
    >
      <FileLine job={job} />
      {job.mappingSource === 'saved' && (
        <Banner tone="success" className="mb-4">
          These columns match a saved mapping, so it was applied. Check it before continuing.
        </Banner>
      )}
      {fields.isError ? (
        <ErrorState error={fields.error} onRetry={() => fields.refetch()} />
      ) : (
        <div className="overflow-x-auto rounded-[10px] border border-line">
          <table className="w-full min-w-[600px] text-[13.5px]">
            <thead className="bg-[#fafaf8]">
              <tr className="border-b border-line">
                <th className="th h-10 px-3 text-left">Column in your file</th>
                <th className="th px-3 text-left">Sample value</th>
                <th className="th px-3 text-left">CRM field</th>
              </tr>
            </thead>
            <tbody>
              {job.headers.map((h, i) => (
                <tr key={h} className="border-b border-line last:border-0">
                  <td className="px-3 py-2.5 font-medium">{h}</td>
                  <td className="max-w-64 truncate px-3 py-2.5 text-muted">{job.samples[h] ?? '–'}</td>
                  <td className="px-3 py-2">
                    <Select aria-label={`CRM field for column ${i + 1}`} value={mapping[h] ?? 'ignore'} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))} className="w-56">
                      <option value="ignore">Ignore column</option>
                      <optgroup label="Customer fields">
                        {(fields.data?.fields ?? []).map((f) => (
                          <option key={f.key} value={f.key}>
                            {f.label}
                            {f.required ? ' *' : ''}
                          </option>
                        ))}
                      </optgroup>
                      {(fields.data?.customFields.length ?? 0) > 0 && (
                        <optgroup label="Custom fields">
                          {fields.data!.customFields.map((f) => (
                            <option key={f.key} value={f.key}>
                              {f.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(touched || problems.some((p) => p.startsWith('Two'))) && problems.length > 0 && (
        <Banner tone="danger" className="mt-4" title={problems[0]}>
          {problems.length > 1 ? problems.slice(1).join(' ') : undefined}
        </Banner>
      )}
      {apiError && (
        <Banner tone="danger" className="mt-4">
          {apiError}
        </Banner>
      )}
      <p className="mt-3 text-[12.5px] text-muted">Full name and Mobile number are required. Mobiles are normalised to +91, state spellings and codes are corrected (Panjab → Punjab), and crop names are translated (Gehu → Wheat).</p>
    </StepCard>
  );
}
