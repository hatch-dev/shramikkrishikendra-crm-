import { useEffect, useRef } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/components/ui';
import { WooCommerceSection } from './WooCommerceSection';
import { WhatsAppSection } from './WhatsAppSection';
import { MatchingSection } from './MatchingSection';
import { TaxonomySection } from './TaxonomySection';
import { ReportRulesSection, RetentionSection, SecuritySection } from './RulesSections';

const SECTIONS = [
  { id: 'woocommerce', label: 'WooCommerce' },
  { id: 'whatsapp', label: 'WhatsApp provider' },
  { id: 'matching', label: 'Duplicate matching rules' },
  { id: 'taxonomy', label: 'Tags and custom fields' },
  { id: 'reports', label: 'Report rules' },
  { id: 'security', label: 'Security' },
  { id: 'retention', label: 'Data retention and privacy' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

/** Queries whose results change card heights; a deep link scrolls only after all of them have settled. */
const DATA_KEYS = [
  ['settings', 'woocommerce'],
  ['settings', 'woocommerce', 'webhooks'],
  ['settings', 'whatsapp'],
  ['whatsapp-status'],
  ['settings', 'matching'],
  ['taxonomy'],
  ['settings', 'reports'],
  ['settings', 'security'],
  ['settings', 'retention'],
];

export function SettingsPage() {
  const raw = (useSearch({ strict: false }) as { section?: unknown }).section;
  // The router may parse search values into numbers or booleans: always compare as strings.
  const section = raw === undefined || raw === null ? undefined : String(raw);
  const navigate = useNavigate();
  const active: SectionId = (SECTIONS.find((s) => s.id === section)?.id ?? 'woocommerce') as SectionId;
  const scrolled = useRef<string | null>(null);

  // Deep link (?section=whatsapp): scroll once the sections above have loaded, so the layout no longer shifts.
  const qc = useQueryClient();
  const fetching = useIsFetching();
  const ready = fetching === 0 && DATA_KEYS.every((k) => qc.getQueryState(k)?.status === 'success' || qc.getQueryState(k)?.status === 'error');
  useEffect(() => {
    if (!ready || !section || scrolled.current === section || !SECTIONS.some((s) => s.id === section)) return;
    const el = document.getElementById(section);
    if (el) {
      scrolled.current = section;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  const go = (id: SectionId) => {
    scrolled.current = id;
    void navigate({ to: '/settings', search: { section: id } as never, replace: true });
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div>
      <PageHeader title="Settings and integrations" subtitle="Super administrator only. Every change is written to the audit log." />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[232px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <ul className="card flex gap-1 overflow-x-auto p-2 lg:flex-col">
            {SECTIONS.map((s) => (
              <li key={s.id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => go(s.id)}
                  aria-current={active === s.id ? 'true' : undefined}
                  className={cn(
                    'w-full whitespace-nowrap rounded-[var(--radius-control)] px-3 py-2 text-left text-[13.5px] font-medium transition-colors lg:whitespace-normal',
                    active === s.id ? 'bg-brand-tint text-text' : 'text-text hover:bg-canvas',
                  )}
                >
                  {s.label}
                </button>
              </li>
            ))}
            <li className="shrink-0">
              <Link to="/segments/seasonal" className="block whitespace-nowrap rounded-[var(--radius-control)] px-3 py-2 text-[13.5px] font-medium hover:bg-canvas">
                Crop calendar
              </Link>
            </li>
          </ul>
        </nav>
        <div className="flex min-w-0 flex-col gap-5">
          <WooCommerceSection />
          <WhatsAppSection />
          <MatchingSection />
          <TaxonomySection />
          <ReportRulesSection />
          <SecuritySection />
          <RetentionSection />
        </div>
      </div>
    </div>
  );
}
