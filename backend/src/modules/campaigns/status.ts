/** Campaign status rules (pure; unit-tested). */

export type CampaignStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'SCHEDULED' | 'SENDING' | 'PAUSED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED' | 'FAILED';

export type CampaignAction = 'edit' | 'submit' | 'approve' | 'reject' | 'pause' | 'resume' | 'cancel' | 'retry' | 'delete' | 'test';

const ALLOWED: Record<CampaignAction, CampaignStatus[]> = {
  edit: ['DRAFT', 'REJECTED'],
  test: ['DRAFT', 'REJECTED', 'PENDING_APPROVAL'],
  submit: ['DRAFT', 'REJECTED'],
  approve: ['PENDING_APPROVAL'],
  reject: ['PENDING_APPROVAL'],
  pause: ['SENDING', 'SCHEDULED', 'APPROVED'],
  resume: ['PAUSED'],
  cancel: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED', 'REJECTED'],
  retry: ['COMPLETED', 'PAUSED', 'FAILED'],
  delete: ['DRAFT', 'REJECTED', 'CANCELLED'],
};

export function canDo(status: string, action: CampaignAction): boolean {
  return (ALLOWED[action] as string[]).includes(status);
}

export const STATUS_LABELS: Record<CampaignStatus, string> = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved',
  SCHEDULED: 'Scheduled',
  SENDING: 'Sending',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  FAILED: 'Failed',
};

export function actionError(status: string, action: CampaignAction): string {
  const label = STATUS_LABELS[status as CampaignStatus] ?? status;
  const verbs: Record<CampaignAction, string> = {
    edit: 'edited',
    test: 'tested',
    submit: 'sent for approval',
    approve: 'approved',
    reject: 'rejected',
    pause: 'paused',
    resume: 'resumed',
    cancel: 'cancelled',
    retry: 'retried',
    delete: 'deleted',
  };
  return `A campaign that is ${label.toLowerCase()} cannot be ${verbs[action]}.`;
}

/** Funnel from recipient status counts. Each later stage includes messages that went further. */
export function funnel(counts: Record<string, number>) {
  const g = (k: string) => counts[k] ?? 0;
  const read = g('READ');
  const delivered = g('DELIVERED') + read;
  const sent = g('SENT') + delivered;
  const submitted = g('SUBMITTED') + sent + g('FAILED') + g('REJECTED');
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    total,
    queued: g('QUEUED'),
    submitted,
    sent,
    delivered,
    read,
    failed: g('FAILED'),
    rejected: g('REJECTED'),
    cancelled: g('CANCELLED'),
    deliveryRate: sent ? Math.round((delivered / sent) * 1000) / 10 : null,
    readRate: delivered ? Math.round((read / delivered) * 1000) / 10 : null,
  };
}

/** Daily limit check: how the audience compares with the number's messaging tier. */
export function tierCheck(eligible: number, dailyLimit: number | null): 'ok' | 'warn' | 'fail' | 'unknown' {
  if (dailyLimit === null) return 'unknown';
  if (eligible > dailyLimit) return 'fail';
  if (eligible > dailyLimit * 0.8) return 'warn';
  return 'ok';
}
