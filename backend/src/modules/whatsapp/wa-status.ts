/** Pure helpers for WhatsApp delivery statuses (unit-tested). */

export const RECIPIENT_STATUSES = ['QUEUED', 'SUBMITTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'REJECTED', 'CANCELLED'] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];

const RANK: Record<string, number> = { QUEUED: 0, SUBMITTED: 1, SENT: 2, DELIVERED: 3, READ: 4 };

/** Maps a Cloud API status value to our recipient status. */
export function providerStatus(s: string): RecipientStatus | null {
  switch (s.toLowerCase()) {
    case 'sent':
      return 'SENT';
    case 'delivered':
      return 'DELIVERED';
    case 'read':
      return 'READ';
    case 'failed':
      return 'FAILED';
    default:
      return null; // 'deleted', 'warning' etc. are ignored
  }
}

/**
 * Statuses only move forward: SUBMITTED → SENT → DELIVERED → READ. Webhooks can arrive out of
 * order, so a late "sent" never overwrites "read". A failure only applies before delivery, and a
 * cancelled recipient stays cancelled. Returns null when the update must be ignored.
 */
export function nextRecipientStatus(current: string, incoming: RecipientStatus): RecipientStatus | null {
  if (current === 'CANCELLED') return null;
  if (incoming === 'FAILED' || incoming === 'REJECTED') {
    if (current === 'DELIVERED' || current === 'READ') return null;
    return current === incoming ? null : incoming;
  }
  if (current === 'FAILED' || current === 'REJECTED') {
    // A later positive status (e.g. delivered after a transient failure on retry) wins.
    return RANK[incoming] !== undefined && RANK[incoming]! >= RANK.SENT! ? incoming : null;
  }
  const from = RANK[current] ?? 0;
  const to = RANK[incoming];
  if (to === undefined || to <= from) return null;
  return incoming;
}

export interface ClassifiedError {
  status: 'FAILED' | 'REJECTED';
  reason: string;
  retryable: boolean;
}

/** Cloud API error codes → readable reason, retry policy and failed vs rejected. */
export function classifyProviderError(code: number | string | undefined, title?: string): ClassifiedError {
  const c = Number(code);
  const known: Record<number, ClassifiedError> = {
    131026: { status: 'FAILED', reason: 'Number is not on WhatsApp', retryable: false },
    131049: { status: 'REJECTED', reason: 'Provider: marketing message limit for this user', retryable: false },
    131050: { status: 'REJECTED', reason: 'Recipient stopped marketing messages from this business', retryable: false },
    131047: { status: 'FAILED', reason: 'Outside the 24-hour window; a template is required', retryable: false },
    131051: { status: 'FAILED', reason: 'Unsupported message type', retryable: false },
    131052: { status: 'FAILED', reason: 'Media download error', retryable: true },
    131053: { status: 'FAILED', reason: 'Media error', retryable: true },
    131056: { status: 'FAILED', reason: 'Too many messages to this number (pair rate limit)', retryable: true },
    130429: { status: 'FAILED', reason: 'Provider rate limit reached', retryable: true },
    130472: { status: 'REJECTED', reason: 'Provider: number is part of an experiment', retryable: false },
    131000: { status: 'FAILED', reason: 'Provider error: something went wrong', retryable: true },
    131016: { status: 'FAILED', reason: 'Provider service unavailable', retryable: true },
    131021: { status: 'FAILED', reason: 'Recipient is the sender number', retryable: false },
    131031: { status: 'REJECTED', reason: 'Provider: business account locked', retryable: false },
    131042: { status: 'REJECTED', reason: 'Provider: payment issue on the business account', retryable: false },
    131045: { status: 'FAILED', reason: 'Provider: phone number not registered', retryable: false },
    132000: { status: 'FAILED', reason: 'Template variables do not match the template', retryable: false },
    132001: { status: 'FAILED', reason: 'Template does not exist in this language', retryable: false },
    132005: { status: 'FAILED', reason: 'Template text too long after variables', retryable: false },
    132007: { status: 'FAILED', reason: 'Template content violates provider policy', retryable: false },
    132015: { status: 'REJECTED', reason: 'Template paused by provider for low quality', retryable: false },
    132016: { status: 'REJECTED', reason: 'Template disabled by provider', retryable: false },
    368: { status: 'REJECTED', reason: 'Provider: blocked business', retryable: false },
    100: { status: 'FAILED', reason: 'Invalid request parameter', retryable: false },
    4: { status: 'FAILED', reason: 'Provider API call limit reached', retryable: true },
    80007: { status: 'FAILED', reason: 'Provider rate limit reached', retryable: true },
  };
  return known[c] ?? { status: 'FAILED', reason: title ? `Provider: ${title}` : `Provider error${Number.isFinite(c) ? ` ${c}` : ''}`, retryable: false };
}

/** True when a reply is an opt-out (keyword match or the "Stop promotions" quick reply). */
export function isOptOutReply(text: string | undefined | null, keywords: string[]): boolean {
  const t = (text ?? '').trim().toLowerCase();
  if (!t) return false;
  return [...keywords, 'Stop promotions'].some((k) => k.trim().toLowerCase() === t);
}

/** Messaging limit tier → daily unique-recipient limit (null = unknown/unlimited). */
export function tierLimit(tier: string | null | undefined): number | null {
  if (!tier) return null;
  const m = /TIER_(\d+)(K|M)?/i.exec(tier);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]?.toUpperCase() === 'M' ? n * 1_000_000 : m[2]?.toUpperCase() === 'K' ? n * 1000 : n;
}
