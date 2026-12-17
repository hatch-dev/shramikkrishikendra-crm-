import * as P from '@radix-ui/react-popover';
import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { Checkbox } from './checkbox';

export interface Option {
  value: string;
  label?: string;
  count?: number;
}

/** Filter dropdown: "State: Punjab", "District: Any". */
export function MultiSelect({ label, options, value, onChange, placeholder = 'Any', searchable = true, className, single }: { label: string; options: Option[]; value: string[]; onChange: (v: string[]) => void; placeholder?: string; searchable?: boolean; className?: string; single?: boolean }) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => options.filter((o) => (o.label ?? o.value).toLowerCase().includes(q.toLowerCase())), [options, q]);
  const summary = value.length === 0 ? placeholder : value.length === 1 ? (options.find((o) => o.value === value[0])?.label ?? value[0]) : `${value.length} selected`;
  return (
    <P.Root>
      <P.Trigger asChild>
        <button type="button" className={cn('inline-flex h-9 items-center justify-between gap-2 rounded-[var(--radius-control)] border bg-white px-3 text-[13.5px] hover:bg-canvas', value.length ? 'border-text/40' : 'border-line', className)}>
          <span className="truncate">
            <span className="text-muted">{label}:</span> {summary}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted" />
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content align="start" sideOffset={4} className="z-50 w-64 rounded-[10px] border border-line bg-white p-2 shadow-lg">
          {searchable && options.length > 7 && <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label.toLowerCase()}`} className="mb-2 h-8 w-full rounded-md border border-line px-2.5 text-[13px] focus:border-ink focus:outline-none" />}
          <div className="max-h-64 overflow-y-auto">
            {filtered.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">No options</p>}
            {filtered.map((o) => (
              <div key={o.value} className="rounded-md px-2 py-1.5 hover:bg-canvas">
                <Checkbox
                  checked={value.includes(o.value)}
                  onCheckedChange={(v) => onChange(single ? (v ? [o.value] : []) : v ? [...value, o.value] : value.filter((x) => x !== o.value))}
                  label={
                    <span className="flex w-full justify-between gap-2 text-[13px]">
                      <span>{o.label ?? o.value}</span>
                      {o.count !== undefined && <span className="text-muted">{o.count.toLocaleString('en-IN')}</span>}
                    </span>
                  }
                />
              </div>
            ))}
          </div>
          {value.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="link mt-1 w-full rounded-md px-2 py-1.5 text-left text-[13px]">
              Clear
            </button>
          )}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** Free-text tag entry with suggestions. */
export function TagInput({ value, onChange, suggestions = [], placeholder = 'Type to search or create a tag', id }: { value: string[]; onChange: (v: string[]) => void; suggestions?: string[]; placeholder?: string; id?: string }) {
  const [text, setText] = useState('');
  const add = (t: string) => {
    const v = t.trim();
    if (v && !value.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...value, v]);
    setText('');
  };
  const matches = text ? suggestions.filter((s) => s.toLowerCase().includes(text.toLowerCase()) && !value.includes(s)).slice(0, 6) : [];
  return (
    <div className="relative">
      <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-white px-2 py-1.5 focus-within:border-ink focus-within:ring-2 focus-within:ring-ink/15">
        {value.map((t) => (
          <span key={t} className="inline-flex h-6 items-center gap-1 rounded-full bg-grey-tint px-2.5 text-[12px] font-medium">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="text-muted hover:text-text">
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(text);
            } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
          }}
          onBlur={() => text && add(text)}
          placeholder={value.length ? '' : placeholder}
          className="h-6 min-w-32 flex-1 border-0 bg-transparent text-sm outline-none placeholder:text-muted/80"
        />
      </div>
      {matches.length > 0 && (
        <div className="absolute z-20 mt-1 w-full rounded-[10px] border border-line bg-white p-1 shadow-lg">
          {matches.map((m) => (
            <button key={m} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(m)} className="block w-full rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-canvas">
              {m}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
