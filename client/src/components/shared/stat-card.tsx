import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type StatTone = 'default' | 'operational' | 'degraded' | 'down' | 'primary';

const TONE_ICON: Record<StatTone, string> = {
  default: 'border-border bg-muted/60 text-muted-foreground',
  primary: 'border-primary/25 bg-primary/10 text-primary',
  operational: 'border-status-operational/25 bg-status-operational/10 text-status-operational',
  degraded: 'border-status-degraded/25 bg-status-degraded/10 text-status-degraded',
  down: 'border-status-down/25 bg-status-down/10 text-status-down',
};

interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: StatTone;
  loading?: boolean;
  className?: string;
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'default',
  loading = false,
  className,
}: StatCardProps) {
  return (
    <Card className={cn('p-4 sm:p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
          {label}
        </p>
        {Icon && (
          <span
            aria-hidden
            className={cn('grid size-7 shrink-0 place-items-center rounded-md border', TONE_ICON[tone])}
          >
            <Icon className="size-3.5" />
          </span>
        )}
      </div>
      <div className="mt-2.5">
        {loading ? (
          <Skeleton className="h-8 w-24" />
        ) : (
          <p className="font-numeric text-[26px] font-semibold leading-none tracking-tight text-foreground">
            {value}
          </p>
        )}
      </div>
      {hint && !loading && (
        <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>
      )}
    </Card>
  );
}
