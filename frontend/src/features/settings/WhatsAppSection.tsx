import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, ErrorState, Field, Input, LoadingRows, Select, StatusBadge, TagInput, toast } from '@/components/ui';
import { fieldErrorsTo, useSaveSection, useSection, type WhatsAppSettings } from './api';
import { SecretField } from './SecretField';

export interface ProviderStatus {
  configured: boolean;
  connected: boolean;
  provider: string;
  displayNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  messagingLimit: string | null;
  dailyLimit: number | null;
  webhookConfigured: boolean;
  checkedAt: string;
  error: string | null;
}

const num = (label: string, min: number, max: number) =>
  z.number({ error: `Enter ${label}` }).int(`Use a whole number`).min(min, `Use ${min} to ${max}`).max(max, `Use ${min} to ${max}`);

const schema = z.object({
  provider: z.literal('meta_cloud'),
  businessAccountId: z.string().trim().regex(/^\d*$/, 'Use the numeric ID from Meta Business Manager'),
  phoneNumberId: z.string().trim().regex(/^\d*$/, 'Use the numeric phone number ID from WhatsApp Manager'),
  graphVersion: z.string().trim().regex(/^v\d+\.\d+$/, 'Use a Graph API version such as v23.0'),
  maxRetries: num('the number of retries', 0, 5),
  ratePerSecond: num('a sending rate', 1, 80),
  optOutKeywords: z.array(z.string().trim().min(1)).min(1, 'Keep at least one opt-out keyword, such as STOP'),
});
type Form = z.infer<typeof schema>;
type SecretKey = 'accessToken' | 'appSecret' | 'verifyToken';

export function useWhatsAppStatus() {
  return useQuery({ queryKey: ['whatsapp-status'], queryFn: () => api<ProviderStatus>('/whatsapp/status'), staleTime: 60_000 });
}

function StatusTile({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="rounded-[10px] border border-line px-4 py-3">
      <div className="text-[12.5px] text-muted">{label}</div>
      <div className={muted ? 'mt-1 text-[15px] font-semibold text-muted' : 'mt-1 text-[20px] font-bold'}>{value}</div>
    </div>
  );
}

export function WhatsAppSection() {
  const q = useSection<WhatsAppSettings>('whatsapp');
  const status = useWhatsAppStatus();
  const qc = useQueryClient();
  const hooks = useQuery({ queryKey: ['settings', 'woocommerce', 'webhooks'], queryFn: () => api<{ deliveryUrl: string }>('/settings/woocommerce/webhooks') });
  const callbackUrl = hooks.data?.deliveryUrl ? hooks.data.deliveryUrl.replace(/\/webhooks\/woocommerce$/, '/webhooks/whatsapp') : `${window.location.origin}/api/v1/webhooks/whatsapp`;
  const [secrets, setSecrets] = useState<Partial<Record<SecretKey, string>>>({});
  const [confirmToken, setConfirmToken] = useState<Record<string, unknown> | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  const form = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { provider: 'meta_cloud', businessAccountId: '', phoneNumberId: '', graphVersion: 'v23.0', maxRetries: 3, ratePerSecond: 20, optOutKeywords: [] },
  });
  const { register, handleSubmit, reset, setError, control, formState } = form;
  const save = useSaveSection<WhatsAppSettings>('whatsapp', fieldErrorsTo(setError));

  const v = q.data?.value;
  useEffect(() => {
    if (v)
      reset({
        provider: 'meta_cloud',
        businessAccountId: v.businessAccountId ?? '',
        phoneNumberId: v.phoneNumberId ?? '',
        graphVersion: v.graphVersion || 'v23.0',
        maxRetries: v.maxRetries,
        ratePerSecond: v.ratePerSecond,
        optOutKeywords: v.optOutKeywords ?? [],
      });
  }, [v, reset]);

  const set = q.data?.secretsSet ?? {};
  const pendingSecrets = Object.entries(secrets).filter(([, val]) => val !== undefined);
  const dirty = formState.isDirty || pendingSecrets.length > 0;
  const configured = Boolean(v?.phoneNumberId && set.accessToken);

  const persist = async (body: Record<string, unknown>) => {
    try {
      await save.mutateAsync(body);
      setSecrets({});
      setTest(null);
    } catch {
      /* shown by the mutation */
    }
  };

  const onSubmit = async (f: Form) => {
    const body: Record<string, unknown> = { ...f };
    for (const [k, val] of pendingSecrets) {
      if (!val?.trim()) {
        setError(k as never, { message: 'Enter the new value or cancel' });
        return;
      }
      body[k] = val.trim();
    }
    // Replacing a working token is a rotation: confirm first (wireframe "Rotate secret confirmation").
    if (body.accessToken && set.accessToken) {
      setConfirmToken(body);
      return;
    }
    await persist(body);
  };

  const runTest = useMutation({
    mutationFn: () => api<{ ok: boolean; status: ProviderStatus }>('/settings/whatsapp/test', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      qc.setQueryData(['whatsapp-status'], r.status);
      setTest(
        r.ok
          ? { ok: true, message: `Connected to ${r.status.verifiedName ?? 'the WhatsApp Business number'} ${r.status.displayNumber ?? ''}. Quality ${r.status.qualityRating ?? 'not reported'}, messaging limit ${r.status.messagingLimit ?? 'not reported'}.` }
          : { ok: false, message: r.status.error ?? 'The provider did not confirm the connection.' },
      );
    },
    onError: (e) => setTest({ ok: false, message: errorMessage(e) }),
  });

  const s = status.data;
  const errs = formState.errors as Record<string, { message?: string } | undefined>;

  return (
    <Card id="whatsapp" className="scroll-mt-20">
      <CardHeader
        title="WhatsApp provider"
        subtitle="Official WhatsApp Cloud API only. Messages are never sent through WhatsApp Web."
        action={!s ? null : s.connected ? <StatusBadge status="HEALTHY" /> : s.configured ? <Badge tone="red">Not connected</Badge> : <Badge tone="grey">Not configured</Badge>}
      />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={4} cols={3} />
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
            {!configured && (
              <Banner tone="info" title="Needs credentials">
                From Meta: the WhatsApp Business Account ID, the phone number ID and a permanent access token (System User token with whatsapp_business_messaging and
                whatsapp_business_management). Delivery and read updates also need the app secret and a verify token you choose, entered in the Meta app’s webhook
                settings together with the callback URL below. Until then campaigns can be prepared and approved, but nothing is sent.
              </Banner>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Provider" required>
                {(id) => (
                  <Select id={id} {...register('provider')}>
                    <option value="meta_cloud">WhatsApp Cloud API (Meta)</option>
                  </Select>
                )}
              </Field>
              <Field label="WhatsApp Business Account ID" required error={errs.businessAccountId?.message}>
                {(id) => <Input id={id} inputMode="numeric" autoComplete="off" aria-invalid={!!errs.businessAccountId} {...register('businessAccountId')} />}
              </Field>
              <Field label="Phone number ID" required error={errs.phoneNumberId?.message}>
                {(id) => <Input id={id} inputMode="numeric" autoComplete="off" aria-invalid={!!errs.phoneNumberId} {...register('phoneNumberId')} />}
              </Field>
              <SecretField
                label="Access token"
                required
                helper="Stored encrypted. Rotate if staff leave."
                isSet={!!set.accessToken}
                masked={v?.accessToken}
                replacement={secrets.accessToken}
                onReplacementChange={(x) => setSecrets((p) => ({ ...p, accessToken: x }))}
                onClear={() => save.mutateAsync({ accessToken: null })}
                error={errs.accessToken?.message}
              />
              <Field label="Webhook callback URL" helper="Paste into Meta › App › WhatsApp › Configuration.">
                {(id) => (
                  <div className="flex gap-2">
                    <Input id={id} readOnly value={callbackUrl} className="bg-canvas text-muted" onFocus={(e) => e.currentTarget.select()} />
                    <Button
                      type="button"
                      size="icon"
                      aria-label="Copy callback URL"
                      onClick={() =>
                        navigator.clipboard
                          .writeText(callbackUrl)
                          .then(() => toast.success('Callback URL copied'))
                          .catch(() => toast.error('Could not copy. Select the address and copy it manually.'))
                      }
                    >
                      <Copy />
                    </Button>
                  </div>
                )}
              </Field>
              <SecretField
                label="Webhook verify token"
                helper="Any long random value; enter the same value in Meta."
                isSet={!!set.verifyToken}
                masked={v?.verifyToken}
                replacement={secrets.verifyToken}
                onReplacementChange={(x) => setSecrets((p) => ({ ...p, verifyToken: x }))}
                onClear={() => save.mutateAsync({ verifyToken: null })}
                error={errs.verifyToken?.message}
              />
              <SecretField
                label="App secret"
                helper="Verifies the signature on delivery updates. Updates without a valid signature are rejected."
                isSet={!!set.appSecret}
                masked={v?.appSecret}
                replacement={secrets.appSecret}
                onReplacementChange={(x) => setSecrets((p) => ({ ...p, appSecret: x }))}
                onClear={() => save.mutateAsync({ appSecret: null })}
                error={errs.appSecret?.message}
              />
              <Field label="Graph API version" error={errs.graphVersion?.message}>
                {(id) => <Input id={id} aria-invalid={!!errs.graphVersion} {...register('graphVersion')} />}
              </Field>
              <Field label="Sending rate (messages per second)" helper="Stay within the number’s throughput." error={errs.ratePerSecond?.message}>
                {(id) => <Input id={id} type="number" min={1} max={80} aria-invalid={!!errs.ratePerSecond} {...register('ratePerSecond', { valueAsNumber: true })} />}
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-3" aria-live="polite">
              {status.isLoading ? (
                <LoadingRows rows={1} cols={3} />
              ) : s?.connected ? (
                <>
                  <StatusTile label="Display number" value={s.displayNumber ?? '–'} />
                  <StatusTile label="Messaging limit" value={s.messagingLimit ?? '–'} />
                  <StatusTile label="Quality rating" value={s.qualityRating ?? '–'} />
                </>
              ) : (
                <>
                  <StatusTile label="Display number" value="Not connected" muted />
                  <StatusTile label="Messaging limit" value="Reported by Meta once connected" muted />
                  <StatusTile label="Quality rating" value="Reported by Meta once connected" muted />
                </>
              )}
            </div>
            {s && !test && (
              <p className="text-[12.5px] text-muted">
                Status checked {ago(s.checkedAt)}
                {s.error ? `: ${s.error}` : ''}
                {s.connected && !s.webhookConfigured ? ' Delivery updates need the app secret and verify token.' : ''}
              </p>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Max retries per failed message" helper="Only temporary failures are retried." error={errs.maxRetries?.message}>
                {(id) => <Input id={id} type="number" min={0} max={5} aria-invalid={!!errs.maxRetries} {...register('maxRetries', { valueAsNumber: true })} />}
              </Field>
              <Field label="Opt-out keywords" helper="Replies that add the number to suppression" error={errs.optOutKeywords?.message}>
                {(id) => <Controller control={control} name="optOutKeywords" render={({ field }) => <TagInput id={id} value={field.value} onChange={field.onChange} placeholder="Type a keyword and press Enter" />} />}
              </Field>
            </div>

            {test && (
              <Banner tone={test.ok ? 'success' : 'danger'} title={test.ok ? 'WhatsApp connected' : 'WhatsApp test failed'}>
                {test.message}
              </Banner>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => runTest.mutate()}
                loading={runTest.isPending}
                loadingText="Testing…"
                disabledReason={dirty ? 'Save your changes first: the test uses the saved settings.' : !configured ? 'Add the phone number ID and access token first.' : undefined}
              >
                Test connection
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending} loadingText="Saving…" disabledReason={!dirty ? 'No changes to save.' : undefined}>
                Save
              </Button>
              {dirty && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
            </div>

            <ConfirmDialog
              open={!!confirmToken}
              onOpenChange={(o) => !o && setConfirmToken(null)}
              title="Replace WhatsApp access token?"
              description="Campaigns that are sending use the new token for their next messages. If Meta rejects it, those campaigns pause until it is fixed. Test the connection after saving."
              confirmLabel="Replace token"
              tone="primary"
              onConfirm={async () => {
                if (confirmToken) await persist(confirmToken);
                setConfirmToken(null);
              }}
            />
          </form>
        )}
      </CardBody>
    </Card>
  );
}
