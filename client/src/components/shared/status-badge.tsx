import type { LucideIcon } from 'lucide-react';
import {
  BellRing,
  CircleCheck,
  CircleDot,
  CirclePause,
  CircleSlash,
  CircleX,
  Send,
  Siren,
  TriangleAlert,
} from 'lucide-react';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import type { AlertStatus, AlertType, CheckStatus, IncidentStatus, ServiceStatus } from '@/types/api';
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

const CHECK_STATUS_META: Record<
  CheckStatus,
  { label: string; variant: BadgeProps['variant']; icon: LucideIcon }
> = {
  up: { label: 'Up', variant: 'operational', icon: CircleCheck },
  degraded: { label: 'Degraded', variant: 'degraded', icon: TriangleAlert },
  down: { label: 'Down', variant: 'down', icon: CircleX },
};

export const CHECK_STATUS_LABELS: Record<CheckStatus, string> = {
  up: 'Up',
  degraded: 'Degraded',
  down: 'Down',
};

/** Badge for an individual check result (up / degraded / down). */
export function CheckStatusBadge({ status, className }: { status: CheckStatus; className?: string }) {
  const meta = CHECK_STATUS_META[status];
  const Icon = meta.icon;
  return (
    <Badge variant={meta.variant} className={className}>
      <Icon aria-hidden />
      {meta.label}
    </Badge>
  );
}

const INCIDENT_STATUS_META: Record<
  IncidentStatus,
  { label: string; variant: BadgeProps['variant']; icon: LucideIcon }
> = {
  open: { label: 'Open', variant: 'down', icon: Siren },
  acknowledged: { label: 'Acknowledged', variant: 'degraded', icon: BellRing },
  resolved: { label: 'Resolved', variant: 'secondary', icon: CircleCheck },
};

export const INCIDENT_STATUS_LABELS: Record<IncidentStatus, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
};

/** Badge for an incident lifecycle state. */
export function IncidentStatusBadge({
  status,
  className,
}: {
  status: IncidentStatus;
  className?: string;
}) {
  const meta = INCIDENT_STATUS_META[status];
  const Icon = meta.icon;
  return (
    <Badge variant={meta.variant} className={className}>
      <Icon aria-hidden />
      {meta.label}
    </Badge>
  );
}

const ALERT_STATUS_META: Record<
  AlertStatus,
  { label: string; variant: BadgeProps['variant']; icon: LucideIcon; description: string }
> = {
  queued: {
    label: 'Queued',
    variant: 'unknown',
    icon: CircleDot,
    description: 'Queued for AgentMail delivery',
  },
  accepted: {
    label: 'Accepted',
    variant: 'operational',
    icon: Send,
    description: 'Accepted by AgentMail; inbox delivery is not yet confirmed',
  },
  delivered: {
    label: 'Delivered',
    variant: 'operational',
    icon: CircleCheck,
    description: 'Delivery confirmed by AgentMail provider evidence',
  },
  failed: {
    label: 'Failed',
    variant: 'down',
    icon: CircleX,
    description: 'AgentMail rejected the message or the request failed',
  },
  skipped: {
    label: 'Skipped',
    variant: 'paused',
    icon: CircleSlash,
    description: 'Not sent because email delivery is not configured or disabled',
  },
};

export const ALERT_STATUS_LABELS: Record<AlertStatus, string> = {
  queued: 'Queued',
  accepted: 'Accepted',
  delivered: 'Delivered',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const ALERT_TYPE_LABELS: Record<AlertType, string> = {
  down: 'Down',
  recovery: 'Recovery',
  test: 'Test',
};

/** Badge for an alert delivery outcome (queued / accepted / delivered / failed / skipped). */
export function AlertStatusBadge({
  status,
  className,
}: {
  status: AlertStatus;
  className?: string;
}) {
  const meta = ALERT_STATUS_META[status];
  const Icon = meta.icon;
  return (
    <Badge variant={meta.variant} className={className} title={meta.description}>
      <Icon aria-hidden />
      {meta.label}
    </Badge>
  );
}
