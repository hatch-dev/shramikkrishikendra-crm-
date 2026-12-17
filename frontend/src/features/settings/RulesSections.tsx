import { useEffect, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from '@tanstack/react-router';
import { ago } from '@/lib/format';
import { Banner, Button, Card, CardBody, CardHeader, Checkbox, ErrorState, Field, Input, LoadingRows, RadioCard } from '@/components/ui';
import { fieldErrorsTo, useSaveSection, useSection, type ReportSettings, type RetentionSettings, type SecuritySettings, type SectionKey } from './api';

const whole = (label: string, min: number, max: number) =>
  z.number({ error: `Enter ${label}` }).int('Use a whole number').min(min, `Use ${min} to ${max.toLocaleString('en-IN')}`).max(max, `Use ${min} to ${max.toLocaleString('en-IN')}`);

function SaveRow({ dirty, pending }: { dirty: boolean; pending: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="submit" variant="primary" loading={pending} loadingText="Saving…" disabledReason={!dirty ? 'No changes to save.' : undefined}>
        Save
      </Button>
      {dirty && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
    </div>
  );
}

function SectionCard({ id, title, subtitle, updatedAt, children }: { id: SectionKey; title: string; subtitle?: string; updatedAt?: string | null; children: ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-20">
      <CardHeader title={title} subtitle={[subtitle, updatedAt ? `Last saved ${ago(updatedAt)}.` : null].filter(Boolean).join(' ') || undefined} />
      <CardBody>{children}</CardBody>
    </Card>
  );
}

// ───────────── Report rules ─────────────

const ORDER_STATUSES: [string, string][] = [
  ['completed', 'Completed'],
  ['processing', 'Processing'],
  ['on-hold', 'On hold'],
  ['pending', 'Pending payment'],
  ['cancelled', 'Cancelled'],
  ['failed', 'Failed'],
];

const reportSchema = z.object({
  salesStatuses: z.array(z.string()).min(1, 'Choose at least one order status'),
  refundMode: z.enum(['REFUND_MONTH', 'ORIGINAL_MONTH']),
  inactiveDays: whole('a number of days', 30, 1095),
  highValueThreshold: z.number({ error: 'Enter an amount in ₹' }).min(0, 'Use 0 or more'),
  newCustomerDays: whole('a number of days', 1, 365),
});
type ReportForm = z.infer<typeof reportSchema>;

export function ReportRulesSection() {
  const q = useSection<ReportSettings>('reports');
  const form = useForm<ReportForm>({ resolver: zodResolver(reportSchema), defaultValues: { salesStatuses: [], refundMode: 'REFUND_MONTH', inactiveDays: 180, highValueThreshold: 50000, newCustomerDays: 30 } });
  const { control, register, handleSubmit, reset, setError, formState } = form;
  const save = useSaveSection<ReportSettings>('reports', fieldErrorsTo(setError));
  const v = q.data?.value;
  useEffect(() => {
    if (v) reset({ salesStatuses: v.salesStatuses, refundMode: v.refundMode, inactiveDays: v.inactiveDays, highValueThreshold: v.highValueThreshold, newCustomerDays: v.newCustomerDays });
  }, [v, reset]);
  const errs = formState.errors;

  return (
    <SectionCard id="reports" title="Report rules" subtitle="The scope says sales use agreed statuses and refund treatment. Values shown are proposals." updatedAt={q.data?.updatedAt}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <LoadingRows rows={4} cols={2} />
      ) : (
        <form onSubmit={handleSubmit((f) => save.mutateAsync(f).catch(() => undefined))} noValidate className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-label font-semibold">Order statuses counted as sales</legend>
            <Controller
              control={control}
              name="salesStatuses"
              render={({ field }) => (
                <>
                  {ORDER_STATUSES.map(([value, label]) => (
                    <Checkbox
                      key={value}
                      label={label}
                      checked={field.value.includes(value)}
                      onCheckedChange={(c) => field.onChange(c ? [...field.value, value] : field.value.filter((x) => x !== value))}
                    />
                  ))}
                </>
              )}
            />
            {errs.salesStatuses?.message && <p className="text-[12.5px] text-danger">{errs.salesStatuses.message}</p>}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-label font-semibold">Refunds</legend>
            <Controller
              control={control}
              name="refundMode"
              render={({ field }) => (
                <div className="grid gap-2 md:grid-cols-2">
                  <RadioCard name="refundMode" value="REFUND_MONTH" checked={field.value === 'REFUND_MONTH'} onChange={field.onChange} label="Deduct refunds from sales in the month of the refund" />
                  <RadioCard name="refundMode" value="ORIGINAL_MONTH" checked={field.value === 'ORIGINAL_MONTH'} onChange={field.onChange} label="Deduct refunds from the original order’s month" />
                </div>
              )}
            />
          </fieldset>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Inactive after (days without an order)" error={errs.inactiveDays?.message}>
              {(id) => <Input id={id} type="number" min={30} max={1095} aria-invalid={!!errs.inactiveDays} {...register('inactiveDays', { valueAsNumber: true })} />}
            </Field>
            <Field label="High-value threshold (lifetime spend, ₹)" error={errs.highValueThreshold?.message}>
              {(id) => <Input id={id} type="number" min={0} step={1000} aria-invalid={!!errs.highValueThreshold} {...register('highValueThreshold', { valueAsNumber: true })} />}
            </Field>
            <Field label="New customer window (days since first order)" error={errs.newCustomerDays?.message}>
              {(id) => <Input id={id} type="number" min={1} max={365} aria-invalid={!!errs.newCustomerDays} {...register('newCustomerDays', { valueAsNumber: true })} />}
            </Field>
          </div>
          <p className="text-[12.5px] text-muted">Changes apply to the dashboard and reports within a minute. When the sales statuses change, every customer’s purchase totals are recalculated in the background.</p>
          <SaveRow dirty={formState.isDirty} pending={save.isPending} />
        </form>
      )}
    </SectionCard>
  );
}

// ───────────── Security ─────────────

const ROLES_2FA: [keyof SecuritySettings['require2fa'], string][] = [
  ['super_admin', 'Super administrator'],
  ['manager', 'Manager'],
  ['marketing_executive', 'Marketing executive'],
  ['sales_executive', 'Sales executive'],
];

const securitySchema = z
  .object({
    inactivityMinutes: whole('minutes', 5, 480),
    lockAfterAttempts: whole('a number of attempts', 3, 20),
    lockMinutes: whole('minutes', 1, 1440),
    minPasswordLength: whole('a length', 12, 128),
    restrictExports: z.boolean(),
    exportIpAllowlist: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    if (!v.restrictExports) return;
    const parts = v.exportIpAllowlist.split(',').map((s) => s.trim()).filter(Boolean);
    if (!parts.length) ctx.addIssue({ code: 'custom', path: ['exportIpAllowlist'], message: 'Enter the office IP address or prefix' });
    const bad = parts.find((p) => !/^[0-9a-fA-F:.]+\*?$/.test(p));
    if (bad) ctx.addIssue({ code: 'custom', path: ['exportIpAllowlist'], message: `“${bad}” is not an IP address or prefix` });
  });
type SecurityForm = z.infer<typeof securitySchema>;

export function SecuritySection() {
  const q = useSection<SecuritySettings>('security');
  const form = useForm<SecurityForm>({
    resolver: zodResolver(securitySchema),
    defaultValues: { inactivityMinutes: 30, lockAfterAttempts: 5, lockMinutes: 15, minPasswordLength: 12, restrictExports: false, exportIpAllowlist: '' },
  });
  const { control, register, handleSubmit, reset, setError, formState, watch } = form;
  const save = useSaveSection<SecuritySettings>('security', fieldErrorsTo(setError));
  const v = q.data?.value;
  useEffect(() => {
    if (v)
      reset({
        inactivityMinutes: v.inactivityMinutes,
        lockAfterAttempts: v.lockAfterAttempts,
        lockMinutes: v.lockMinutes,
        minPasswordLength: v.minPasswordLength,
        restrictExports: Boolean(v.exportIpAllowlist),
        exportIpAllowlist: v.exportIpAllowlist,
      });
  }, [v, reset]);
  const errs = formState.errors;
  const restrict = watch('restrictExports');
  const lockMinutes = watch('lockMinutes');

  const onSubmit = ({ restrictExports, exportIpAllowlist, ...rest }: SecurityForm) =>
    save.mutateAsync({ ...rest, exportIpAllowlist: restrictExports ? exportIpAllowlist.split(',').map((s) => s.trim()).filter(Boolean).join(', ') : '' }).catch(() => undefined);

  return (
    <SectionCard id="security" title="Security" updatedAt={q.data?.updatedAt}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <LoadingRows rows={4} cols={3} />
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          <Banner tone="warning" title="Two-factor authentication arrives in a later phase">
            Sign-in uses email and password only today. The options below record the agreed policy; they are not enforced until 2FA is built.
          </Banner>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {ROLES_2FA.map(([key, label]) => (
              <Checkbox key={key} checked={v?.require2fa[key] ?? false} onCheckedChange={() => undefined} disabled label={`Require 2FA: ${label}`} description="Later phase" />
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Sign out after inactivity (minutes)" error={errs.inactivityMinutes?.message}>
              {(id) => <Input id={id} type="number" min={5} max={480} aria-invalid={!!errs.inactivityMinutes} {...register('inactivityMinutes', { valueAsNumber: true })} />}
            </Field>
            <Field label="Lock account after failed attempts" helper={Number.isFinite(lockMinutes) ? `Locked for ${lockMinutes} minutes` : undefined} error={errs.lockAfterAttempts?.message}>
              {(id) => <Input id={id} type="number" min={3} max={20} aria-invalid={!!errs.lockAfterAttempts} {...register('lockAfterAttempts', { valueAsNumber: true })} />}
            </Field>
            <Field label="Lock duration (minutes)" error={errs.lockMinutes?.message}>
              {(id) => <Input id={id} type="number" min={1} max={1440} aria-invalid={!!errs.lockMinutes} {...register('lockMinutes', { valueAsNumber: true })} />}
            </Field>
            <Field label="Minimum password length" helper="Applies to new and changed passwords." error={errs.minPasswordLength?.message}>
              {(id) => <Input id={id} type="number" min={12} max={128} aria-invalid={!!errs.minPasswordLength} {...register('minPasswordLength', { valueAsNumber: true })} />}
            </Field>
            <div className="flex flex-col gap-2 md:col-span-2">
              <Controller
                control={control}
                name="restrictExports"
                render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} label="Allow exports only from office IP range" description="Optional extra control" />}
              />
              {restrict && (
                <Field label="Office IP addresses or prefixes" helper="Comma-separated, e.g. 203.0.113.24, 198.51.100.*. Exports from other addresses are refused." error={errs.exportIpAllowlist?.message}>
                  {(id) => <Input id={id} placeholder="203.0.113.24" aria-invalid={!!errs.exportIpAllowlist} {...register('exportIpAllowlist')} />}
                </Field>
              )}
            </div>
          </div>
          <SaveRow dirty={formState.isDirty} pending={save.isPending} />
        </form>
      )}
    </SectionCard>
  );
}

// ───────────── Data retention ─────────────

const retentionSchema = z.object({
  archivedCustomerDeleteMonths: whole('a number of months', 0, 240),
  auditKeepMonths: whole('a number of months', 12, 240),
  exportFileHours: whole('a number of hours', 1, 168),
  backupNote: z.string().trim().max(300, 'Keep this under 300 characters'),
});
type RetentionForm = z.infer<typeof retentionSchema>;

export function RetentionSection() {
  const q = useSection<RetentionSettings>('retention');
  const form = useForm<RetentionForm>({ resolver: zodResolver(retentionSchema), defaultValues: { archivedCustomerDeleteMonths: 0, auditKeepMonths: 36, exportFileHours: 24, backupNote: '' } });
  const { register, handleSubmit, reset, setError, formState } = form;
  const save = useSaveSection<RetentionSettings>('retention', fieldErrorsTo(setError));
  const v = q.data?.value;
  useEffect(() => {
    if (v) reset({ archivedCustomerDeleteMonths: v.archivedCustomerDeleteMonths, auditKeepMonths: v.auditKeepMonths, exportFileHours: v.exportFileHours, backupNote: v.backupNote });
  }, [v, reset]);
  const errs = formState.errors;

  return (
    <SectionCard id="retention" title="Data retention and privacy" updatedAt={q.data?.updatedAt}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <LoadingRows rows={3} cols={3} />
      ) : (
        <form onSubmit={handleSubmit((f) => save.mutateAsync(f).catch(() => undefined))} noValidate className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Delete archived customers after (months)" helper="Retention period aligned with the DPDP Act. 0 = keep until erased by hand. Policy recorded; automatic deletion is not scheduled yet." error={errs.archivedCustomerDeleteMonths?.message}>
              {(id) => <Input id={id} type="number" min={0} max={240} aria-invalid={!!errs.archivedCustomerDeleteMonths} {...register('archivedCustomerDeleteMonths', { valueAsNumber: true })} />}
            </Field>
            <Field label="Keep audit log for (months)" helper="Policy recorded; the audit purge is not scheduled yet." error={errs.auditKeepMonths?.message}>
              {(id) => <Input id={id} type="number" min={12} max={240} aria-invalid={!!errs.auditKeepMonths} {...register('auditKeepMonths', { valueAsNumber: true })} />}
            </Field>
            <Field label="Delete export files after (hours)" helper="Applies to new exports. Expired files are removed hourly." error={errs.exportFileHours?.message}>
              {(id) => <Input id={id} type="number" min={1} max={168} aria-invalid={!!errs.exportFileHours} {...register('exportFileHours', { valueAsNumber: true })} />}
            </Field>
          </div>
          <Field label="Backups" helper="Backups run on the server (database host), not in the CRM. Record the agreed schedule here." error={errs.backupNote?.message}>
            {(id) => <Input id={id} placeholder="Daily, kept 30 days" {...register('backupNote')} />}
          </Field>
          <Banner tone="success">
            A customer can ask for their data to be erased. Use “Erase personal data” on the customer profile; orders are kept with personal fields removed. Opt-out
            suppressions are kept so the number is never messaged again.
          </Banner>
          <SaveRow dirty={formState.isDirty} pending={save.isPending} />
          <p className="text-[12.5px] text-muted">
            Erasures and every other change are recorded in the{' '}
            <Link to="/users/audit" className="link">
              audit log
            </Link>
            .
          </p>
        </form>
      )}
    </SectionCard>
  );
}
