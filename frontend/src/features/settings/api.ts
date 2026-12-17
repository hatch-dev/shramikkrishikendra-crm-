import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { api, ApiError } from '@/lib/api';
import { toast } from '@/components/ui';
import { errorMessage } from '@/lib/utils';

export type SectionKey = 'woocommerce' | 'whatsapp' | 'matching' | 'reports' | 'security' | 'retention';

export interface SectionDisplay<T> {
  section: SectionKey;
  /** Secret fields arrive masked ("••••••••••••1234") or null when not set. */
  value: T;
  secretsSet: Record<string, boolean>;
  updatedAt: string | null;
}

export interface WooSettings {
  storeUrl: string;
  apiVersion: string;
  consumerKey: string | null;
  consumerSecret: string | null;
  webhookSecret: string | null;
  migrationFrom: string;
  reconciliationSchedule: 'nightly' | 'six_hourly' | 'off';
}

export interface WhatsAppSettings {
  provider: 'meta_cloud';
  businessAccountId: string;
  phoneNumberId: string;
  accessToken: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  graphVersion: string;
  maxRetries: number;
  ratePerSecond: number;
  optOutKeywords: string[];
}

export type MatchKey = 'mobile' | 'email' | 'name_pin';
export interface MatchingRule {
  priority: number;
  match: MatchKey;
  action: 'LINK' | 'REVIEW';
  enabled: boolean;
}
export interface MatchingSettings {
  rules: MatchingRule[];
  importDefaultAction: 'SKIP' | 'FILL_EMPTY' | 'UPDATE_SELECTED' | 'REVIEW';
  importOverwriteFields: string[];
}

export interface ReportSettings {
  salesStatuses: string[];
  refundMode: 'REFUND_MONTH' | 'ORIGINAL_MONTH';
  inactiveDays: number;
  highValueThreshold: number;
  newCustomerDays: number;
}

export interface SecuritySettings {
  require2fa: { super_admin: boolean; manager: boolean; marketing_executive: boolean; sales_executive: boolean };
  inactivityMinutes: number;
  lockAfterAttempts: number;
  lockMinutes: number;
  minPasswordLength: number;
  exportIpAllowlist: string;
}

export interface RetentionSettings {
  archivedCustomerDeleteMonths: number;
  auditKeepMonths: number;
  exportFileHours: number;
  backupNote: string;
}

export function useSection<T>(section: SectionKey) {
  return useQuery({ queryKey: ['settings', section], queryFn: () => api<SectionDisplay<T>>(`/settings/${section}`) });
}

const LABELS: Record<SectionKey, string> = {
  woocommerce: 'WooCommerce settings',
  whatsapp: 'WhatsApp provider settings',
  matching: 'Duplicate matching rules',
  reports: 'Report rules',
  security: 'Security settings',
  retention: 'Data retention settings',
};

/**
 * Saves a partial section. Secret fields: omit to keep, send a new value to replace, send null to clear.
 * Field errors from the API (400 errors[]) are handed to `onFieldErrors`; anything else is a toast.
 */
export function useSaveSection<T>(section: SectionKey, onFieldErrors?: (errors: { path: string; message: string }[]) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<SectionDisplay<T>>(`/settings/${section}`, { method: 'PUT', body }),
    onSuccess: (res) => {
      qc.setQueryData(['settings', section], res);
      void qc.invalidateQueries({ queryKey: ['rules'] });
      if (section === 'woocommerce') void qc.invalidateQueries({ queryKey: ['sync-status'] });
      if (section === 'whatsapp') void qc.invalidateQueries({ queryKey: ['whatsapp-status'] });
      toast.success(`${LABELS[section]} saved`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length && onFieldErrors) {
        onFieldErrors(e.errors);
        toast.error(e.errors.length === 1 ? e.errors[0]!.message : `${e.errors.length} fields need attention before you can save.`);
      } else {
        toast.error(errorMessage(e));
      }
    },
  });
}

/** Maps API field errors (path "a.b") onto a react-hook-form instance. */
export function fieldErrorsTo<T extends FieldValues>(setError: UseFormSetError<T>) {
  return (errors: { path: string; message: string }[]) => {
    for (const e of errors) if (e.path) setError(e.path as Path<T>, { type: 'server', message: e.message });
  };
}

/** Last four characters of a masked secret, e.g. "••••••••••••1234" → "1234". */
export function secretTail(masked: string | null | undefined) {
  if (!masked) return null;
  const tail = masked.replace(/•/g, '');
  return tail || null;
}
