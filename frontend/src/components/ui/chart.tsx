import { useEffect, useRef } from 'react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';

export const CHART = { green: '#007518', orange: '#EE6A3A', grey: '#D9D9D4', text: '#5F5F5A', line: '#E3E3DF', ink: '#B8481C' };

let loader: Promise<typeof import('./echarts-setup')> | null = null;
const loadECharts = () => (loader ??= import('./echarts-setup'));

/** ECharts wrapper (tree-shaken, loaded on first use). Resizes with its container. */
export function EChart({ option, height = 260, className, ariaLabel }: { option: EChartsCoreOption; height?: number; className?: string; ariaLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const latest = useRef(option);
  latest.current = option;

  const apply = (o: EChartsCoreOption) =>
    chart.current?.setOption({ textStyle: { fontFamily: 'Inter Variable, Inter, sans-serif', color: CHART.text }, animationDuration: 300, ...o }, true);

  useEffect(() => {
    let disposed = false;
    let ro: ResizeObserver | undefined;
    void loadECharts().then(({ echarts }) => {
      if (disposed || !ref.current) return;
      chart.current = echarts.init(ref.current, undefined, { renderer: 'canvas' });
      apply(latest.current);
      ro = new ResizeObserver(() => chart.current?.resize());
      ro.observe(ref.current);
    });
    return () => {
      disposed = true;
      ro?.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);
  useEffect(() => {
    apply(option);
  }, [option]);
  return <div ref={ref} role="img" aria-label={ariaLabel} className={className} style={{ height, width: '100%' }} />;
}

/** Horizontal bar list (Customers by source / state). */
export function BarList({ rows, color = CHART.green, format = (n: number) => n.toLocaleString('en-IN') }: { rows: { label: string; value: number; onClick?: () => void }[]; color?: string; format?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(0,1fr)_90px_64px] items-center gap-3 text-[13px] sm:grid-cols-[minmax(0,1fr)_120px_70px]">
          {r.onClick ? (
            <button type="button" onClick={r.onClick} className="truncate text-left hover:underline">
              {r.label}
            </button>
          ) : (
            <span className="truncate">{r.label}</span>
          )}
          <span className="h-2 rounded-full bg-grey-tint">
            <span className="block h-2 rounded-full" style={{ width: `${Math.max(2, (r.value / max) * 100)}%`, background: color }} />
          </span>
          <span className="text-right font-semibold tabular-nums">{format(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}
