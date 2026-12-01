import * as React from 'react';
import { cn } from '@/lib/utils';

export interface TableProps extends React.ComponentProps<'table'> {
  wrapperLabel?: string;
}

/**
 * Semantic shadcn/ui data table inside a keyboard-scrollable region (`tabIndex={0}`).
 *
 * @param props - Native table attributes plus optional `wrapperLabel` for screen readers.
 * @returns Responsive scrollable semantic table.
 * @example
 * <Table wrapperLabel="Daftar tiket operasional"><TableHeader>...</TableHeader></Table>
 */
export function Table({ className, wrapperLabel = 'Tabel data', ...props }: TableProps) {
  return (
    <div
      data-slot="table-container"
      tabIndex={0}
      role="region"
      aria-label={wrapperLabel}
      className="relative w-full overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-md"
    >
      <table
        data-slot="table"
        className={cn('w-full caption-bottom text-[13px] border-collapse', className)}
        {...props}
      />
    </div>
  );
}

export function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot="table-header"
      className={cn('[&_tr]:border-b border-border bg-muted/40', className)}
      {...props}
    />
  );
}

export function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  );
}

export function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b border-border transition-colors hover:bg-muted/40 data-[state=selected]:bg-muted',
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-9 px-3.5 text-left align-middle text-[11px] font-medium text-muted-foreground whitespace-nowrap [&:has([role=checkbox])]:pr-0',
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'px-3.5 py-2.5 align-middle text-[13px] text-foreground whitespace-nowrap [&:has([role=checkbox])]:pr-0',
        className,
      )}
      {...props}
    />
  );
}
