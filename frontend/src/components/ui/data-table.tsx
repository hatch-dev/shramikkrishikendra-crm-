import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type RowSelectionState, type SortingState, type OnChangeFn } from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Checkbox } from './checkbox';
import { EmptyState, LoadingRows } from './feedback';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    align?: 'left' | 'right' | 'center';
    width?: string;
    className?: string;
  }
}

/**
 * Server-driven data table: sortable headers show the sort icon, numbers right-aligned,
 * the first column holds the record name and a second line.
 */
export function DataTable<T>({
  data,
  columns,
  loading,
  empty,
  sorting,
  onSortingChange,
  selectable,
  rowSelection,
  onRowSelectionChange,
  getRowId,
  onRowClick,
  className,
  rowClassName,
  minWidth = 720,
}: {
  data: T[];
  columns: ColumnDef<T, any>[];
  loading?: boolean;
  empty?: ReactNode;
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  selectable?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  getRowId?: (row: T) => string;
  onRowClick?: (row: T) => void;
  className?: string;
  rowClassName?: (row: T) => string | undefined;
  minWidth?: number;
}) {
  const selectCol: ColumnDef<T, any> = {
    id: '__select',
    meta: { width: '44px' },
    enableSorting: false,
    header: ({ table }) => (
      <Checkbox
        aria-label="Select all rows on this page"
        checked={table.getIsAllRowsSelected() ? true : table.getIsSomeRowsSelected() ? 'indeterminate' : false}
        onCheckedChange={(v) => table.toggleAllRowsSelected(v)}
      />
    ),
    cell: ({ row }) => (
      <span onClick={(e) => e.stopPropagation()}>
        <Checkbox aria-label="Select row" checked={row.getIsSelected()} onCheckedChange={(v) => row.toggleSelected(v)} />
      </span>
    ),
  };
  const table = useReactTable({
    data,
    columns: selectable ? [selectCol, ...columns] : columns,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    state: { sorting: sorting ?? [], rowSelection: rowSelection ?? {} },
    onSortingChange,
    onRowSelectionChange,
    enableRowSelection: selectable,
    getRowId: getRowId as never,
    enableSortingRemoval: false,
  });

  return (
    <div className={cn('overflow-hidden rounded-[10px] border border-line bg-white', className)}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13.5px]" style={{ minWidth }}>
          <thead className="bg-[#fafaf8]">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-line">
                {hg.headers.map((h) => {
                  const meta = h.column.columnDef.meta;
                  const canSort = h.column.getCanSort() && Boolean(onSortingChange);
                  const dir = h.column.getIsSorted();
                  return (
                    <th
                      key={h.id}
                      style={{ width: meta?.width }}
                      className={cn('th h-10 whitespace-nowrap px-3 text-left align-middle', meta?.align === 'right' && 'text-right', meta?.align === 'center' && 'text-center')}
                      aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                    >
                      {h.isPlaceholder ? null : canSort ? (
                        <button type="button" onClick={h.column.getToggleSortingHandler()} className={cn('inline-flex items-center gap-1 uppercase hover:text-text', meta?.align === 'right' && 'flex-row-reverse')}>
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          {dir === 'asc' ? <ArrowUp className="size-3.5" /> : dir === 'desc' ? <ArrowDown className="size-3.5" /> : <ChevronsUpDown className="size-3.5 opacity-60" />}
                        </button>
                      ) : (
                        flexRender(h.column.columnDef.header, h.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {!loading &&
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={cn('border-b border-line last:border-b-0', onRowClick && 'cursor-pointer hover:bg-canvas/70', row.getIsSelected() && 'bg-green-tint/40', rowClassName?.(row.original))}
                >
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta;
                    return (
                      <td key={cell.id} className={cn('px-3 py-2.5 align-middle', meta?.align === 'right' && 'text-right tabular-nums', meta?.align === 'center' && 'text-center', meta?.className)}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {loading && <LoadingRows cols={Math.min(columns.length, 6)} />}
      {!loading && data.length === 0 && (empty ?? <EmptyState title="Nothing here yet" />)}
    </div>
  );
}

/** First-column cell: record name plus a second line. */
export function NameCell({ title, sub, onClick, href }: { title: ReactNode; sub?: ReactNode; onClick?: () => void; href?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      {onClick || href ? (
        <a href={href} onClick={(e) => { if (onClick) { e.preventDefault(); e.stopPropagation(); onClick(); } }} className="link truncate">
          {title}
        </a>
      ) : (
        <span className="truncate font-semibold">{title}</span>
      )}
      {sub && <span className="truncate text-[12.5px] text-muted">{sub}</span>}
    </div>
  );
}

/** Converts TanStack sorting state to {sort, dir} API params and back. */
export function toSortParams(s: SortingState) {
  const first = s[0];
  return first ? { sort: first.id, dir: first.desc ? 'desc' : 'asc' } : {};
}
