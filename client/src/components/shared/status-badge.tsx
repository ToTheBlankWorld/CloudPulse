import type { LucideIcon } from 'lucide-react';
import { CircleCheck, CircleDot, CirclePause, CircleX, TriangleAlert } from 'lucide-react';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import type { ServiceStatus } from '@/types/api';
import { cn } from '@/lib/utils';

const STATUS_META: Record<
  ServiceStatus,
  { label: string; variant: BadgeProps['variant']; icon: LucideIcon }
> = {
  operational: { label: 'Operational', variant: 'operational', icon: CircleCheck },
  degraded: { label: 'Degraded', variant: 'degraded', icon: TriangleAlert },
  down: { label: 'Down', variant: 'down', icon: CircleX },
  paused: { label: 'Paused', variant: 'paused', icon: CirclePause },
  unknown: { label: 'Pending', variant: 'unknown', icon: CircleDot },
};

export const SERVICE_STATUS_LABELS: Record<ServiceStatus, string> = {
  operational: 'Operational',
  degraded: 'Degraded',
  down: 'Down',
  paused: 'Paused',
  unknown: 'Pending first check',
};

export function StatusBadge({
  status,
  className,
  size = 'default',
}: {
  status: ServiceStatus;
  className?: string;
  size?: 'default' | 'lg';
}) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <Badge
      variant={meta.variant}
      className={cn(size === 'lg' && 'px-2.5 py-1 text-xs', className)}
      title={SERVICE_STATUS_LABELS[status]}
    >
      <Icon aria-hidden />
      {meta.label}
    </Badge>
  );
}

/** Small colored dot used in dense lists (always paired with adjacent text). */
export function StatusDot({ status, className }: { status: ServiceStatus; className?: string }) {
  const colorClass: Record<ServiceStatus, string> = {
    operational: 'bg-status-operational',
    degraded: 'bg-status-degraded',
    down: 'bg-status-down',
    paused: 'bg-status-paused',
    unknown: 'bg-status-unknown',
  };
  const pulse = status === 'down' ? 'animate-pulse-dot' : status === 'operational' ? 'animate-pulse-dot' : '';
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2 shrink-0 rounded-full', colorClass[status], pulse, className)}
    />
  );
}
