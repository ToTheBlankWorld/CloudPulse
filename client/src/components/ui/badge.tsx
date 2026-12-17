import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 tracking-wide transition-colors [&_svg]:pointer-events-none [&_svg]:size-3',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary/12 text-primary',
        secondary: 'border-border bg-secondary text-secondary-foreground',
        outline: 'border-border bg-transparent text-muted-foreground',
        destructive: 'border-transparent bg-destructive/12 text-destructive',
        operational:
          'border-status-operational/25 bg-status-operational/10 text-status-operational',
        degraded: 'border-status-degraded/25 bg-status-degraded/10 text-status-degraded',
        down: 'border-status-down/25 bg-status-down/10 text-status-down',
        paused: 'border-status-paused/25 bg-status-paused/10 text-status-paused',
        unknown: 'border-status-unknown/25 bg-status-unknown/10 text-status-unknown',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
