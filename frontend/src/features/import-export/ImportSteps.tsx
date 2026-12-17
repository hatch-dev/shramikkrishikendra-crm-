import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, RotateCcw } from 'lucide-react';
import { ApiError, api, downloadAuthed, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Checkbox, ErrorState, Field, KpiCard, LoadingRows, Pagination, RadioCard, StatusBadge, TagInput, Tabs, Textarea, toast } from '@/components/ui';
import { FileLine, StepCard, useSetJob } from './wizard-shared';
import { ACTION_LABELS, type DuplicateAction, type ImportFields, type ImportJob, type ImportRow } from './types';

const downloadErrors = (job: ImportJob) => downloadAuthed(`/imports/${job.id}/error-file`, `${job.fileName.replace(/\.[^.]+$/, '')}_errors.csv`).catch((e) => toast.error(errorMessage(e)));

/** "raw → normalised" when the value changed, otherwise just the value. */
function Changed({ raw, value }: { raw: unknown; value: string | null }) {
  const r = raw === null || raw === undefined ? '' : String(raw).trim();
  if (!value) return <span>{r || '–'}</span>;
  if (!r || r === value) return <span>{value}</span>;
  return (
    <span>
      <span className="text-muted">{r}</span> <span aria-label="becomes">→</span> {value}
    </span>
  );
}

type RowFilter = 'all' | 'VALID' | 'ERROR' | 'DUPLICATE';

export function ValidateStep({ job, onBack, onNext }: { job: ImportJob; onBack: () => void; onNext: () => void }) {
  const [filter, setFilter] = useState<RowFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const rows = useQuery({
    queryKey: ['import-rows', job.id, job.status, filter, page, pageSize],
    queryFn: () => api<Page<ImportRow>>(`/imports/${job.id}/rows`, { query: { result: filter === 'all' ? undefined : filter, page, pageSize } }),
    placeholderData: keepPreviousData,
  });
  const header = (field: string) => Object.entries(job.mapping).find(([, t]) => t === field)?.[0];
  const mobileCol = header('mobile');
  const stateCol = header('state');
  const pinCol = header('pincode');
  const importable = job.validRows + job.duplicateRows;

  return (
    <StepCard
      n={3}
      title="Validate and preview"
      footer={
        <>
          <Button onClick={onBack}>Back to mapping</Button>
          <div className="flex flex-wrap gap-2">
            {job.errorRows > 0 && (
              <Button onClick={() => downloadErrors(job)}>
                <Download />
                Download error rows
              </Button>
            )}
            <Button variant="primary" onClick={onNext} disabledReason={importable ? undefined : 'No rows can be imported. Fix the file and upload it again.'}>
              Continue
            </Button>
          </div>
        </>
      }
    >
      <FileLine job={job} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Rows" value={num(job.totalRows)} />
        <KpiCard label="Ready" value={num(job.validRows)} />
        <KpiCard label="Errors" value={num(job.errorRows)} sub="Will be skipped" subTone={job.errorRows ? 'red' : 'muted'} />
        <KpiCard label="Possible duplicates" value={num(job.duplicateRows)} sub="Handled in step 4" />
      </div>
      <Tabs
        className="mb-3 mt-5"
        value={filter}
        onChange={(v) => (setFilter(v), setPage(1))}
        items={[
          { value: 'all', label: 'All rows', count: job.totalRows },
          { value: 'VALID', label: 'Ready', count: job.validRows },
          { value: 'ERROR', label: 'Errors', count: job.errorRows },
          { value: 'DUPLICATE', label: 'Possible duplicates', count: job.duplicateRows },
        ]}
      />
      {rows.isError ? (
        <ErrorState error={rows.error} onRetry={() => rows.refetch()} />
      ) : !rows.data ? (
        <LoadingRows rows={6} cols={6} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-[10px] border border-line">
            <table className="w-full min-w-[820px] text-[13.5px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-b border-line">
                  <th className="th h-10 w-16 px-3 text-right">Row</th>
                  <th className="th px-3 text-left">Name</th>
                  <th className="th px-3 text-left">Mobile (normalised)</th>
                  <th className="th px-3 text-left">State (normalised)</th>
                  <th className="th px-3 text-left">PIN</th>
                  <th className="th px-3 text-left">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.data.items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-muted">
                      No rows in this view.
                    </td>
                  </tr>
                ) : (
                  rows.data.items.map((r) => {
                    // Mobile and state changes are already shown in their columns; keep the rest (crops, matches).
                    const shown = new Set([mobileCol && `${String(r.raw[mobileCol] ?? '').trim()} → ${r.mobileDisplay}`, stateCol && `${String(r.raw[stateCol] ?? '').trim()} → ${r.state}`]);
                    const otherNotes = r.notes.filter((n) => !shown.has(n));
                    return (
                      <tr key={r.rowNumber} className="border-b border-line align-top last:border-0">
                        <td className="px-3 py-2.5 text-right tabular-nums text-muted">{r.rowNumber}</td>
                        <td className="px-3 py-2.5">{r.fullName ?? <span className="text-muted">–</span>}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{mobileCol ? <Changed raw={r.raw[mobileCol]} value={r.mobileDisplay} /> : '–'}</td>
                        <td className="px-3 py-2.5">{stateCol ? <Changed raw={r.raw[stateCol]} value={r.state} /> : (r.state ?? '–')}</td>
                        <td className="px-3 py-2.5 tabular-nums">{r.pincode ?? (pinCol ? String(r.raw[pinCol] ?? '–') : '–')}</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={r.result} />
                          {r.errors.length > 0 && <div className="mt-1 text-[12.5px] text-danger">{r.errors.join(' · ')}</div>}
                          {otherNotes.length > 0 && <div className="mt-1 text-[12.5px] text-muted">{otherNotes.join(' · ')}</div>}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {rows.data.total > 0 && <Pagination page={rows.data.page} pageSize={rows.data.pageSize} total={rows.data.total} label="rows" onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
        </>
      )}
    </StepCard>
  );
}

const FIELD_LABELS: Record<string, string> = {
  fullName: 'Full name',
  email: 'Email',
  address: 'Address',
  city: 'City / village',
  district: 'District',
  state: 'State',
  pincode: 'PIN code',
  country: 'Country',
  cropTypes: 'Crop type',
  tags: 'Tags',
};

interface MatchingSettings {
  value: { rules: { priority: number; match: 'mobile' | 'email' | 'name_pin'; action: 'LINK' | 'REVIEW'; enabled: boolean }[]; importDefaultAction: DuplicateAction; importOverwriteFields: string[] };
}

function rulesText(m: MatchingSettings['value']) {
  const names = { mobile: 'Mobile (exact, normalised)', email: 'Email (exact)', name_pin: 'Name + PIN code (similar names)' };
  const on = m.rules.filter((r) => r.enabled).sort((a, b) => a.priority - b.priority);
  return on.length ? on.map((r) => names[r.match]).join(', then ') : 'No matching rules are enabled';
}

export function OptionsStep({ job, onBack, onNext }: { job: ImportJob; onBack: () => void; onNext: () => void }) {
  const can = useCan();
  const setJob = useSetJob();
  const fields = useQuery({ queryKey: ['import-fields'], queryFn: () => api<ImportFields>('/imports/fields'), staleTime: 5 * 60_000 });
  const matching = useQuery({ queryKey: ['settings', 'matching'], queryFn: () => api<MatchingSettings>('/settings/matching'), enabled: can(P.SETTINGS_MANAGE), staleTime: 60_000 });
  const facets = useQuery({ queryKey: ['customer-facets'], queryFn: () => api<{ tags: string[] }>('/customers/facets'), enabled: can(P.CUSTOMERS_VIEW), staleTime: 5 * 60_000 });
  const [action, setAction] = useState<DuplicateAction>(job.duplicateAction);
  const [updateFields, setUpdateFields] = useState<string[]>(job.updateFields);
  const [consent, setConsent] = useState<'UNVERIFIED' | 'OPTED_IN'>(job.consentStatus);
  const [evidence, setEvidence] = useState(job.consentEvidence ?? '');
  const [tags, setTags] = useState<string[]>(job.tagNames);
  const [err, setErr] = useState<ApiError | Error | null>(null);
  const allowed = matching.data?.value.importOverwriteFields;

  const save = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${job.id}/options`, { method: 'PUT', body: { duplicateAction: action, updateFields: action === 'UPDATE_SELECTED' ? updateFields : [], consentStatus: consent, consentEvidence: consent === 'OPTED_IN' ? evidence.trim() : null, tagNames: tags } }),
    onSuccess: (j) => {
      setJob(j);
      onNext();
    },
    onError: (e) => setErr(e as Error),
  });
  const fieldErr = (p: string) => (err instanceof ApiError ? err.fieldError(p) : undefined);
  const evidenceError = fieldErr('consentEvidence');

  return (
    <StepCard
      n={4}
      title="Duplicates and consent"
      footer={
        <>
          <Button onClick={onBack}>Back</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => (setErr(null), save.mutate())} disabled={action === 'UPDATE_SELECTED' && !updateFields.length}>
            Continue
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        {err && !evidenceError && <Banner tone="danger">{errorMessage(err)}</Banner>}
        <p className="text-[13.5px] text-muted">
          {matching.data ? (
            <>
              Matching rule in use: <span className="text-text">{rulesText(matching.data.value)}</span>.
            </>
          ) : (
            'Rows are matched to existing customers with the agreed matching rules (mobile, then email).'
          )}{' '}
          {can(P.SETTINGS_MANAGE) && (
            <Link to="/settings" search={{ section: 'matching' } as never} className="link">
              Edit rules
            </Link>
          )}
        </p>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-label mb-2 font-semibold">When a row matches an existing customer ({plural(job.duplicateRows)})</legend>
          <div className="grid gap-2 md:grid-cols-2">
            <RadioCard name="dup" value="SKIP" checked={action === 'SKIP'} onChange={() => setAction('SKIP')} label={ACTION_LABELS.SKIP} description="Existing customer stays exactly as it is" />
            <RadioCard name="dup" value="FILL_EMPTY" checked={action === 'FILL_EMPTY'} onChange={() => setAction('FILL_EMPTY')} label={ACTION_LABELS.FILL_EMPTY} description="Never overwrites a value that already exists" />
            <RadioCard name="dup" value="UPDATE_SELECTED" checked={action === 'UPDATE_SELECTED'} onChange={() => setAction('UPDATE_SELECTED')} label={ACTION_LABELS.UPDATE_SELECTED} description="Choose which fields the file may overwrite (as agreed in the update rules)" />
            <RadioCard name="dup" value="REVIEW" checked={action === 'REVIEW'} onChange={() => setAction('REVIEW')} label={ACTION_LABELS.REVIEW} description="A person decides each match in Customers › Possible duplicates" />
          </div>
          {action === 'UPDATE_SELECTED' && (
            <div className="mt-2 rounded-[10px] border border-line p-3">
              <p className="text-label mb-2 font-semibold">Fields the file may overwrite</p>
              <div className="grid gap-2 sm:grid-cols-3">
                {(fields.data?.updatableFields ?? Object.keys(FIELD_LABELS)).map((f) => {
                  const blocked = allowed ? !allowed.includes(f) : false;
                  return (
                    <Checkbox
                      key={f}
                      disabled={blocked}
                      checked={updateFields.includes(f)}
                      onCheckedChange={(v) => setUpdateFields((cur) => (v ? [...cur, f] : cur.filter((x) => x !== f)))}
                      label={FIELD_LABELS[f] ?? f}
                      description={blocked ? 'Not allowed by the update rules' : undefined}
                    />
                  );
                })}
              </div>
              {allowed && allowed.length === 0 && <p className="mt-2 text-[12.5px] text-muted">The update rules in Settings do not allow any field to be overwritten yet.</p>}
              {!updateFields.length && <p className="mt-2 text-[12.5px] text-danger">Choose at least one field.</p>}
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-label mb-2 font-semibold">Marketing consent for new customers in this file</legend>
          <div className="grid gap-2 md:grid-cols-2">
            <RadioCard name="consent" value="UNVERIFIED" checked={consent === 'UNVERIFIED'} onChange={() => setConsent('UNVERIFIED')} label="Unverified" description="Excluded from campaigns until someone verifies consent with evidence" />
            <RadioCard name="consent" value="OPTED_IN" checked={consent === 'OPTED_IN'} onChange={() => setConsent('OPTED_IN')} label="Opted in, with evidence" description="Attach or reference the evidence (forms, registers)" />
          </div>
          {consent === 'OPTED_IN' && (
            <Field label="Consent evidence" required error={evidenceError} helper="Where the signed forms or register are kept. Recorded on every customer and in the audit log.">
              {(id) => <Textarea id={id} value={evidence} maxLength={500} onChange={(e) => setEvidence(e.target.value)} aria-invalid={Boolean(evidenceError)} placeholder="Kisan Mela Ludhiana 2026 sign-up register, pages 1–48" />}
            </Field>
          )}
        </fieldset>

        <Field label="Tag all imported customers" helper="Optional">
          {(id) => <TagInput id={id} value={tags} onChange={setTags} suggestions={facets.data?.tags ?? []} />}
        </Field>
      </div>
    </StepCard>
  );
}

function plural(n: number) {
  return `${num(n)} row${n === 1 ? '' : 's'}`;
}

export function RunStep({ job, onBack }: { job: ImportJob; onBack?: () => void }) {
  const setJob = useSetJob();
  const start = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${job.id}/start`, { body: {} }),
    onSuccess: setJob,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const resume = useMutation({
    mutationFn: () => api<ImportJob>(`/imports/${job.id}/resume`, { body: {} }),
    onSuccess: (j) => {
      setJob(j);
      toast.success('Import resumed');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const notStarted = job.status === 'UPLOADED' || job.status === 'VALIDATED';
  const active = job.status === 'QUEUED' || job.status === 'RUNNING';
  const failed = job.status === 'FAILED';
  const updatedLabel = job.duplicateAction === 'UPDATE_SELECTED' ? 'Updated (selected fields)' : 'Updated (empty fields)';

  if (notStarted) {
    const importable = job.validRows + job.duplicateRows;
    return (
      <StepCard
        n={5}
        title="Import"
        footer={
          <>
            {onBack ? <Button onClick={onBack}>Back</Button> : <span />}
            <Button variant="primary" loading={start.isPending} onClick={() => start.mutate()} disabledReason={importable ? undefined : 'No rows can be imported.'}>
              Start import
            </Button>
          </>
        }
      >
        <FileLine job={job} />
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13.5px]">
          <li>
            {num(job.validRows)} new row{job.validRows === 1 ? '' : 's'} will be created; {num(job.errorRows)} row{job.errorRows === 1 ? '' : 's'} with errors will be skipped.
          </li>
          <li>
            {num(job.duplicateRows)} possible duplicate{job.duplicateRows === 1 ? '' : 's'}: <span className="font-semibold">{ACTION_LABELS[job.duplicateAction].toLowerCase()}</span>
            {job.duplicateAction === 'UPDATE_SELECTED' && ` (${job.updateFields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})`}.
          </li>
          <li>
            Marketing consent for new customers: <StatusBadge status={job.consentStatus} />
            {job.consentStatus === 'OPTED_IN' && job.consentEvidence && <span className="text-muted"> · {job.consentEvidence}</span>}
          </li>
          {job.tagNames.length > 0 && <li>Tagged: {job.tagNames.join(', ')}</li>}
        </ul>
        <p className="mt-3 text-[12.5px] text-muted">The import runs in the background in batches of {job.batchSize}. Every batch is saved as it completes.</p>
      </StepCard>
    );
  }

  return (
    <StepCard n={5} title="Import">
      <FileLine job={job} />
      {active && (
        <div className="mb-5">
          <div className="mb-1.5 flex flex-wrap justify-between gap-2 text-[13.5px]">
            <span>
              {job.status === 'QUEUED' ? 'Waiting to start…' : `Processing in batches of ${job.batchSize} · batch ${num(job.progress.currentBatch)} of ${num(job.progress.totalBatches)}`}
            </span>
            <span className="font-semibold tabular-nums">{job.progress.percent}%</span>
          </div>
          <div className="h-2.5 rounded-full bg-grey-tint" role="progressbar" aria-label="Import progress" aria-valuenow={job.progress.percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-2.5 rounded-full bg-green transition-[width]" style={{ width: `${job.progress.percent}%` }} />
          </div>
          <p className="mt-2 text-[12.5px] text-muted">You can leave this page. The import continues in the background and appears in Import / Export.</p>
        </div>
      )}
      {failed && (
        <Banner
          tone="danger"
          title="Import interrupted"
          className="mb-5"
          action={
            <Button size="sm" variant="primary" loading={resume.isPending} onClick={() => resume.mutate()}>
              <RotateCcw />
              Resume
            </Button>
          }
        >
          {job.error ?? 'The import stopped before finishing. Resume to continue from the first unsaved row.'}
        </Banner>
      )}
      {job.status === 'COMPLETED' && (
        <Banner tone="success" title="Finished" className="mb-5">
          Import finished: {num(job.createdCount)} created, {num(job.failedCount)} failed.
        </Banner>
      )}
      {job.status === 'CANCELLED' && (
        <Banner tone="info" title="Import cancelled" className="mb-5">
          {num(job.processedRows)} of {num(job.totalRows)} rows were processed before the import was cancelled. Upload the file again to import the rest.
        </Banner>
      )}

      <p className="text-label mb-2 font-semibold">{active ? 'Result so far' : 'Result'}</p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiCard label="Created" value={num(job.createdCount)} />
        <KpiCard label={updatedLabel} value={num(job.updatedCount)} />
        <KpiCard label="Sent to review" value={num(job.reviewCount)} />
        <KpiCard label="Skipped duplicates" value={num(job.skippedCount)} />
        <KpiCard label="Failed" value={num(job.failedCount)} subTone={job.failedCount ? 'red' : 'muted'} sub={job.failedCount ? 'See error file' : undefined} />
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        {job.failedCount > 0 && (
          <Button onClick={() => downloadErrors(job)}>
            <Download />
            Download error file
          </Button>
        )}
        {job.reviewCount > 0 && (
          <Button asChild>
            <Link to="/customers/duplicates">Open duplicate review</Link>
          </Button>
        )}
        {job.createdCount + job.updatedCount > 0 && (
          <Button asChild>
            <Link to="/customers" search={{ importJobId: job.id, sort: 'createdAt', dir: 'desc' } as never}>
              View imported customers
            </Link>
          </Button>
        )}
      </div>
    </StepCard>
  );
}
