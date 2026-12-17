import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

type Tone = 'green' | 'orange' | 'yellow' | 'red' | 'grey' | 'blue';

const TONES: Record<Tone, string> = {
  green: 'bg-green-tint text-green [--dot:#007518]',
  orange: 'bg-brand-tint text-ink [--dot:#EE6A3A]',
  yellow: 'bg-warn text-warn-ink [--dot:#C78A00]',
  red: 'bg-danger-tint text-danger [--dot:#B42318]',
  grey: 'bg-grey-tint text-muted [--dot:#8A8A84]',
  blue: 'bg-[#e8eefb] text-[#2450a6] [--dot:#2450a6]',
};

/** Every status is a dot + word badge with one fixed mapping across all screens. */
const STATUS: Record<string, [Tone, string]> = {
  // customer
  ACTIVE: ['green', 'Active'],
  NEW: ['orange', 'New'],
  REPEAT: ['green', 'Repeat buyer'],
  INACTIVE: ['grey', 'Inactive'],
  ARCHIVED: ['grey', 'Archived'],
  MERGED: ['grey', 'Merged'],
  // consent
  OPTED_IN: ['green', 'Opted in'],
  UNVERIFIED: ['yellow', 'Unverified'],
  OPTED_OUT: ['red', 'Opted out'],
  SUPPRESSED: ['red', 'Suppressed'],
  NOT_GIVEN: ['grey', 'Not given'],
  // campaign
  DRAFT: ['grey', 'Draft'],
  PENDING_APPROVAL: ['yellow', 'Pending approval'],
  APPROVED: ['green', 'Approved'],
  SCHEDULED: ['orange', 'Scheduled'],
  SENDING: ['orange', 'Sending'],
  COMPLETED: ['green', 'Completed'],
  REJECTED: ['red', 'Rejected'],
  CANCELLED: ['grey', 'Cancelled'],
  PAUSED: ['yellow', 'Paused'],
  FAILED: ['red', 'Failed'],
  // recipient
  QUEUED: ['grey', 'Queued'],
  SUBMITTED: ['grey', 'Submitted'],
  SENT: ['blue', 'Sent'],
  DELIVERED: ['green', 'Delivered'],
  READ: ['green', 'Read'],
  // order (WooCommerce slugs)
  pending: ['yellow', 'Pending payment'],
  processing: ['orange', 'Processing'],
  'on-hold': ['yellow', 'On hold'],
  completed: ['green', 'Completed'],
  cancelled: ['grey', 'Cancelled'],
  refunded: ['red', 'Refunded'],
  failed: ['red', 'Failed'],
  'checkout-draft': ['grey', 'Draft'],
  // sync and jobs
  RUNNING: ['orange', 'Running'],
  PROCESSED: ['green', 'Processed'],
  DUPLICATE_IGNORED: ['grey', 'Duplicate ignored'],
  RETRYING: ['yellow', 'Retrying'],
  READY: ['green', 'Ready'],
  EXPIRED: ['grey', 'Expired'],
  UPLOADED: ['grey', 'Uploaded'],
  VALIDATED: ['blue', 'Validated'],
  // validation rows
  VALID: ['green', 'Valid'],
  ERROR: ['red', 'Error'],
  DUPLICATE: ['yellow', 'Possible duplicate'],
  CREATED: ['green', 'Created'],
  UPDATED: ['green', 'Updated'],
  SKIPPED: ['grey', 'Skipped'],
  REVIEW: ['yellow', 'Sent to review'],
  // lists and templates
  STATIC: ['grey', 'Static'],
  DYNAMIC: ['blue', 'Dynamic'],
  MARKETING: ['orange', 'Marketing'],
  UTILITY: ['blue', 'Utility'],
  PENDING: ['yellow', 'Pending'],
  AWAITING: ['yellow', 'Awaiting client approval'],
  HEALTHY: ['green', 'Healthy'],
  NOT_CONNECTED: ['grey', 'Not connected'],
  ELIGIBLE: ['green', 'Eligible'],
  EXCLUDED: ['red', 'Excluded'],
  INVITED: ['yellow', 'Invited'],
  DEACTIVATED: ['grey', 'Deactivated'],
  ENABLED: ['green', 'Enabled'],
  NOT_SET_UP: ['grey', 'Not set up'],
};

export function Badge({ tone = 'grey', children, dot = true, className }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold', TONES[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-[var(--dot)]" aria-hidden />}
      {children}
    </span>
  );
}

export function StatusBadge({ status, label, className }: { status: string | null | undefined; label?: string; className?: string }) {
  if (!status) return <span className="text-muted">–</span>;
  const [tone, text] = STATUS[status] ?? STATUS[status.toUpperCase()] ?? ['grey', status.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())];
  return (
    <Badge tone={tone} className={className}>
      {label ?? text}
    </Badge>
  );
}

export function statusLabel(status: string) {
  return (STATUS[status] ?? STATUS[status.toUpperCase()])?.[1] ?? status;
}

/** Neutral chip for tags. */
export function Chip({ children, onRemove, className }: { children: ReactNode; onRemove?: () => void; className?: string }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1 rounded-full bg-grey-tint px-2.5 text-[12px] font-medium text-text', className)}>
      {children}
      {onRemove && (
        <button type="button" onClick={onRemove} className="-mr-1 ml-0.5 rounded-full px-1 text-muted hover:bg-black/10 hover:text-text" aria-label={`Remove ${String(children)}`}>
          ×
        </button>
      )}
    </span>
  );
}
