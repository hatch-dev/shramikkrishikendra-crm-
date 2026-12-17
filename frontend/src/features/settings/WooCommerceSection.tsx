import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { useSyncStatus } from '@/lib/queries';
import { ago, dateTime } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, Card, CardBody, CardHeader, ErrorState, Field, Input, LoadingRows, Select, StatusBadge } from '@/components/ui';
import { fieldErrorsTo, useSaveSection, useSection, type WooSettings } from './api';
import { SecretField } from './SecretField';

const schema = z.object({
  storeUrl: z
    .string()
    .trim()
    .min(1, 'Enter the store URL')
    .url('Enter the full address, starting with https://')
    .refine((v) => /^https:\/\//i.test(v) || /^http:\/\/(localhost|127\.0\.0\.1)/i.test(v), 'Use the https:// address of the store'),
  apiVersion: z.string().min(1),
  migrationFrom: z.string(),
  reconciliationSchedule: z.enum(['nightly', 'six_hourly', 'off']),
});
type Form = z.infer<typeof schema>;
type SecretKey = 'consumerKey' | 'consumerSecret' | 'webhookSecret';

interface WebhookTopic {
  topic: string;
  status: 'HEALTHY' | 'FAILED' | 'NO_DELIVERIES';
  lastDeliveryAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

type TestResult = { ok: true; message: string } | { ok: false; message: string };

function ConnectionBadge() {
  const s = useSyncStatus().data as { configured?: boolean; connection?: { status: string; message?: string; checkedAt: string | null } } | undefined;
  if (!s) return null;
  const c = s.connection;
  if (!s.configured || c?.status === 'not_configured') return <Badge tone="grey">Not connected</Badge>;
  if (c?.status === 'healthy') return <StatusBadge status="HEALTHY" />;
  if (c?.status === 'error') return <Badge tone="red">Connection failed</Badge>;
  return <Badge tone="yellow">Not tested</Badge>;
}

export function WooCommerceSection() {
  const q = useSection<WooSettings>('woocommerce');
  const qc = useQueryClient();
  const sync = useSyncStatus();
  const hooks = useQuery({ queryKey: ['settings', 'woocommerce', 'webhooks'], queryFn: () => api<{ deliveryUrl: string; topics: WebhookTopic[] }>('/settings/woocommerce/webhooks') });
  const [secrets, setSecrets] = useState<Partial<Record<SecretKey, string>>>({});
  const [test, setTest] = useState<TestResult | null>(null);
  const [registerResult, setRegisterResult] = useState<{ ok: boolean; message: string } | null>(null);

  const form = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { storeUrl: '', apiVersion: 'wc/v3', migrationFrom: '', reconciliationSchedule: 'nightly' } });
  const { register, handleSubmit, reset, setError, formState } = form;
  const save = useSaveSection<WooSettings>('woocommerce', fieldErrorsTo(setError));

  const v = q.data?.value;
  useEffect(() => {
    if (v) reset({ storeUrl: v.storeUrl, apiVersion: v.apiVersion || 'wc/v3', migrationFrom: v.migrationFrom ?? '', reconciliationSchedule: v.reconciliationSchedule });
  }, [v, reset]);

  const pendingSecrets = Object.entries(secrets).filter(([, val]) => val !== undefined);
  const dirty = formState.isDirty || pendingSecrets.length > 0;
  const set = q.data?.secretsSet ?? {};
  const configured = Boolean(v?.storeUrl && set.consumerKey && set.consumerSecret);

  const onSubmit = async (f: Form) => {
    const body: Record<string, unknown> = { ...f, storeUrl: f.storeUrl.replace(/\/+$/, '') };
    for (const [k, val] of pendingSecrets) {
      if (!val?.trim()) {
        setError(k as never, { message: 'Enter the new value or cancel' });
        return;
      }
      body[k] = val.trim();
    }
    try {
      await save.mutateAsync(body);
      setSecrets({});
      setTest(null);
    } catch {
      /* shown by the mutation */
    }
  };

  const clearSecret = (k: SecretKey) => save.mutateAsync({ [k]: null });

  const runTest = useMutation({
    mutationFn: () => api<{ ok: boolean; message: string }>('/settings/woocommerce/test', { method: 'POST', body: {} }),
    onSuccess: (r) => setTest(r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message }),
    onError: (e) => setTest({ ok: false, message: errorMessage(e) }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['sync-status'] }),
  });

  const registerHooks = useMutation({
    mutationFn: () => api<{ created: string[]; skipped: string[]; deliveryUrl: string; secretGenerated: boolean }>('/settings/woocommerce/webhooks/register', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      const parts = [r.created.length ? `Created: ${r.created.join(', ')}.` : 'No new webhooks were needed.', r.skipped.length ? `Already registered: ${r.skipped.join(', ')}.` : '', r.secretGenerated ? 'A new webhook secret was generated and saved.' : ''];
      setRegisterResult({ ok: true, message: parts.filter(Boolean).join(' ') });
      void qc.invalidateQueries({ queryKey: ['settings', 'woocommerce'] });
    },
    onError: (e) => setRegisterResult({ ok: false, message: errorMessage(e) }),
  });

  const conn = (sync.data as { connection?: { status: string; message?: string; checkedAt: string | null } } | undefined)?.connection;

  return (
    <Card id="woocommerce" className="scroll-mt-20">
      <CardHeader title="WooCommerce" subtitle={q.data?.updatedAt ? `Last saved ${ago(q.data.updatedAt)}` : undefined} action={<ConnectionBadge />} />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={4} cols={3} />
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
            {!configured && (
              <Banner tone="info" title="Needs credentials">
                Add the store URL and a <b>read-only</b> REST API key (consumer key and secret) from WooCommerce › Settings › Advanced › REST API. Orders, products and
                reconciliation start once the connection test passes. Live webhooks also need a webhook secret and a public HTTPS address for this CRM.
              </Banner>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Store URL" required error={formState.errors.storeUrl?.message}>
                {(id) => <Input id={id} type="url" inputMode="url" placeholder="https://shramikkrishikendra.com" aria-invalid={!!formState.errors.storeUrl} {...register('storeUrl')} />}
              </Field>
              <Field label="API version" error={formState.errors.apiVersion?.message}>
                {(id) => (
                  <Select id={id} {...register('apiVersion')}>
                    <option value="wc/v3">WooCommerce REST API v3</option>
                  </Select>
                )}
              </Field>
              <SecretField
                label="Consumer key"
                required
                helper="Read-only key. Stored encrypted."
                isSet={!!set.consumerKey}
                masked={v?.consumerKey}
                replacement={secrets.consumerKey}
                onReplacementChange={(x) => setSecrets((s) => ({ ...s, consumerKey: x }))}
                onClear={() => clearSecret('consumerKey')}
                error={(formState.errors as Record<string, { message?: string }>).consumerKey?.message}
              />
              <SecretField
                label="Consumer secret"
                required
                isSet={!!set.consumerSecret}
                masked={v?.consumerSecret}
                replacement={secrets.consumerSecret}
                onReplacementChange={(x) => setSecrets((s) => ({ ...s, consumerSecret: x }))}
                onClear={() => clearSecret('consumerSecret')}
                error={(formState.errors as Record<string, { message?: string }>).consumerSecret?.message}
              />
              <Field label="Historical migration from" helper="Agreed migration period. Orders from this date are imported by the historical migration." error={formState.errors.migrationFrom?.message}>
                {(id) => <Input id={id} type="date" {...register('migrationFrom')} />}
              </Field>
              <Field label="Reconciliation schedule" helper="Re-checks recent orders against WooCommerce to catch missed webhooks.">
                {(id) => (
                  <Select id={id} {...register('reconciliationSchedule')}>
                    <option value="nightly">Nightly at 3:00 am</option>
                    <option value="six_hourly">Every 6 hours</option>
                    <option value="off">Off</option>
                  </Select>
                )}
              </Field>
              <SecretField
                label="Webhook secret"
                helper="Must match the secret on each WooCommerce webhook. Deliveries with a wrong signature are rejected."
                isSet={!!set.webhookSecret}
                masked={v?.webhookSecret}
                replacement={secrets.webhookSecret}
                onReplacementChange={(x) => setSecrets((s) => ({ ...s, webhookSecret: x }))}
                onClear={() => clearSecret('webhookSecret')}
                error={(formState.errors as Record<string, { message?: string }>).webhookSecret?.message}
              />
              <Field label="Webhook delivery URL" helper="Register this address for each topic in WooCommerce, or use Re-register webhooks." className="md:col-span-2">
                {(id) => <Input id={id} readOnly value={hooks.data?.deliveryUrl ?? ''} className="bg-canvas text-muted" onFocus={(e) => e.currentTarget.select()} />}
              </Field>
            </div>

            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[520px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-9 px-3 text-left">Webhook topic</th>
                    <th className="th px-3 text-left">Status</th>
                    <th className="th px-3 text-left">Last delivery</th>
                  </tr>
                </thead>
                <tbody>
                  {hooks.isLoading ? (
                    <tr>
                      <td colSpan={3} className="px-3 py-3">
                        <LoadingRows rows={3} cols={3} />
                      </td>
                    </tr>
                  ) : hooks.isError ? (
                    <tr>
                      <td colSpan={3} className="px-3 py-3 text-danger">
                        {errorMessage(hooks.error)}
                      </td>
                    </tr>
                  ) : (
                    hooks.data?.topics.map((t) => (
                      <tr key={t.topic} className="border-b border-line last:border-0">
                        <td className="px-3 py-2.5 font-medium">{t.topic}</td>
                        <td className="px-3 py-2.5">{t.status === 'NO_DELIVERIES' ? <Badge tone="grey">No deliveries yet</Badge> : <StatusBadge status={t.status} />}</td>
                        <td className="px-3 py-2.5 text-muted">
                          {t.lastDeliveryAt ? dateTime(t.lastDeliveryAt) : '–'}
                          {t.status === 'FAILED' && t.lastError ? <span className="text-danger"> · {t.lastError}</span> : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {conn?.checkedAt && !test && (
              <p className="text-[12.5px] text-muted">
                Last connection test {ago(conn.checkedAt)}: {conn.message}
              </p>
            )}
            {test &&
              (test.ok ? (
                <Banner tone="success" title="WooCommerce connected">
                  {test.message}
                </Banner>
              ) : (
                <Banner tone="danger" title="WooCommerce test failed">
                  {test.message}
                </Banner>
              ))}
            {registerResult && (
              <Banner tone={registerResult.ok ? 'success' : 'danger'} title={registerResult.ok ? 'Webhooks registered' : 'Could not register webhooks'}>
                {registerResult.message}
              </Banner>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => runTest.mutate()}
                loading={runTest.isPending}
                loadingText="Testing…"
                disabledReason={dirty ? 'Save your changes first: the test uses the saved settings.' : !configured ? 'Add the store URL, consumer key and consumer secret first.' : undefined}
              >
                Test connection
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setRegisterResult(null);
                  registerHooks.mutate();
                }}
                loading={registerHooks.isPending}
                disabledReason={dirty ? 'Save your changes first.' : !configured ? 'Connect WooCommerce first. Registering webhooks needs a key with read/write access.' : undefined}
              >
                <RefreshCw />
                Re-register webhooks
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending} loadingText="Saving…" disabledReason={!dirty ? 'No changes to save.' : undefined}>
                Save
              </Button>
              {dirty && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
            </div>
            <p className="text-[12.5px] text-muted">CRM edits stay in the CRM. Two-way customer sync to WooCommerce is off and outside the initial scope.</p>
          </form>
        )}
      </CardBody>
    </Card>
  );
}
