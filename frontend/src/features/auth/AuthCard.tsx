import type { ReactNode } from 'react';
import { Leaf } from 'lucide-react';

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="card px-7 py-8 shadow-sm">
          <div className="mb-6 flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-[10px] bg-green text-white">
              <Leaf className="size-5" />
            </span>
            <span className="text-[15px] font-bold">Shramik CRM</span>
          </div>
          <h1 className="text-[22px] font-bold leading-tight">{title}</h1>
          {subtitle && <p className="mt-1.5 text-[13.5px] text-muted">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
        <p className="mt-4 text-center text-[12px] text-muted">Shramik Krishi Kendra · Staff access only</p>
      </div>
    </div>
  );
}
