import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-sm border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 [&>svg]:size-3 [&>svg]:pointer-events-none transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'border-border bg-background text-foreground',
        muted: 'border-border bg-muted/60 text-muted-foreground',
        warning:
          'border-amber-500/35 bg-amber-500/8 text-amber-800 dark:text-amber-400',
        destructive:
          'border-red-500/35 bg-red-500/8 text-red-700 dark:text-red-400',
      },
    },
    defaultVariants: {
      variant: 'outline',
    },
  },
);

export interface BadgeProps
  extends React.ComponentProps<'span'>,
    VariantProps<typeof badgeVariants> {}

/**
 * Minimal sharp-cornered badge primitive (4px radius, never pill-shaped).
 *
 * @param props - Span attributes plus `variant`.
 * @returns Styled badge element.
 * @example
 * <Badge variant="outline">Splitter 1:16</Badge>
 */
export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
