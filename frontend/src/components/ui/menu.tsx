import * as M from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hidden?: boolean;
}

export function Menu({ items, trigger, label = 'More actions', align = 'end' }: { items: MenuItem[]; trigger?: ReactNode; label?: string; align?: 'start' | 'end' }) {
  const visible = items.filter((i) => !i.hidden);
  return (
    <M.Root>
      <M.Trigger asChild>
        {trigger ?? (
          <button type="button" aria-label={label} className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line bg-white text-text hover:bg-canvas">
            <MoreHorizontal className="size-4" />
          </button>
        )}
      </M.Trigger>
      <M.Portal>
        <M.Content align={align} sideOffset={4} className="z-50 min-w-44 rounded-[10px] border border-line bg-white p-1 shadow-lg">
          {visible.map((i, idx) => (
            <M.Item
              key={idx}
              disabled={i.disabled}
              onSelect={i.onSelect}
              className={cn(
                'flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[13.5px] outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-canvas [&_svg]:size-4',
                i.danger ? 'text-danger' : 'text-text',
              )}
            >
              {i.icon}
              {i.label}
            </M.Item>
          ))}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
