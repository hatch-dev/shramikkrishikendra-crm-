import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Stepper({ steps, current, onStep }: { steps: string[]; current: number; onStep?: (i: number) => void }) {
  return (
    <ol className="flex flex-wrap items-center gap-2">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s} className="flex items-center gap-2">
            {i > 0 && <span className={cn('h-px w-6 sm:w-10', done || active ? 'bg-green' : 'bg-line')} aria-hidden />}
            <button
              type="button"
              disabled={!onStep || i > current}
              onClick={() => onStep?.(i)}
              aria-current={active ? 'step' : undefined}
              className={cn('flex items-center gap-2 rounded-full pr-1 text-[13px]', active ? 'font-semibold text-text' : done ? 'text-text' : 'text-muted', onStep && i <= current && 'hover:underline')}
            >
              <span className={cn('flex size-6 items-center justify-center rounded-full text-[12px] font-semibold', done ? 'bg-green text-white' : active ? 'bg-brand text-text' : 'border border-line bg-white text-muted')}>
                {done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
              </span>
              {s}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
