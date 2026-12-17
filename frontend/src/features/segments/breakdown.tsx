import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Breakdown } from './types';

/** Exclusion rows in the order the wireframe shows them; each customer falls in exactly one. */
export const BREAKDOWN_ROWS: { key: keyof Breakdown; label: string; reason: string }[] = [
  { key: 'optedOut', label: 'Opted out', reason: 'OPTED_OUT' },
  { key: 'unverified', label: 'Consent unverified (imported)', reason: 'UNVERIFIED' },
  { key: 'notGiven', label: 'Consent not given', reason: 'NOT_GIVEN' },
  { key: 'invalidMobile', label: 'Invalid mobile', reason: 'INVALID_MOBILE' },
  { key: 'suppressed', label: 'Suppressed', reason: 'SUPPRESSED' },
  { key: 'duplicateMobiles', label: 'Duplicate mobiles', reason: 'DUPLICATE' },
];

/** "Eligible for WhatsApp 1,908 / Opted out 120 / …" list used by the live count card. */
export function BreakdownList({ breakdown, dim }: { breakdown: Breakdown; dim?: boolean }) {
  return (
    <dl className={cn('flex flex-col text-[13.5px] transition-opacity', dim && 'opacity-60')}>
      <div className="flex items-center justify-between border-b border-line py-2">
        <dt className="font-semibold">Eligible for WhatsApp</dt>
        <dd className="font-bold tabular-nums text-green">{num(breakdown.eligible)}</dd>
      </div>
      {BREAKDOWN_ROWS.map((r) => (
        <div key={r.key} className="flex items-center justify-between border-b border-line py-2 last:border-0">
          <dt className="text-muted">{r.label}</dt>
          <dd className="font-semibold tabular-nums">{num(breakdown[r.key])}</dd>
        </div>
      ))}
    </dl>
  );
}
