import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BellRing,
  CheckCheck,
  Clock,
  Eye,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { IncidentStatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
} from '@/lib/format';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { incidentsApi, type ListIncidentsParams } from '@/services/incidents';
import { servicesApi } from '@/services/services';
import type { AnalyticsRange, Incident, IncidentStatus } from '@/types/api';

const STATUS_TABS: { value: IncidentStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'resolved', label: 'Resolved' },
];

const RANGE_OPTIONS: { value: AnalyticsRange | 'all'; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

function isRange(value: string | null): value is AnalyticsRange {
  return value === '24h' || value === '7d' || value === '30d';
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </dt>
      <dd className="break-words text-[13px] text-foreground">{children}</dd>
    </div>
  );
}

export default function IncidentsPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialService = searchParams.get('serviceId') ?? 'all';
  const initialRange = searchParams.get('range');

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<IncidentStatus | 'all'>('all');
  const [serviceId, setServiceId] = useState(initialService);
  const [range, setRange] = useState<AnalyticsRange | 'all'>(
    isRange(initialRange) ? initialRange : 'all',
  );
  const [detailId, setDetailId] = useState<string | null>(null);
  const [resolveTarget, setResolveTarget] = useState<Incident | null>(null);

  const servicesQuery = useQuery({
    queryKey: ['services', 'filter-options'],
    queryFn: () => servicesApi.list({ limit: 100, sort: 'name', order: 'asc' }),
  });

  const params: ListIncidentsParams = useMemo(
    () => ({
      page,
      limit: 15,
      status: status === 'all' ? undefined : status,
      serviceId: serviceId === 'all' ? undefined : serviceId,
      range: range === 'all' ? undefined : range,
    }),
    [page, status, serviceId, range],
  );

  const incidentsQuery = useQuery({
    queryKey: ['incidents', 'list', params],
    queryFn: () => incidentsApi.list(params),
    placeholderData: keepPreviousData,
  });

  const syncParams = (next: { serviceId?: string; range?: AnalyticsRange | 'all' }) => {
    const nextService = next.serviceId ?? serviceId;
    const nextRange = next.range ?? range;
    const params = new URLSearchParams();
    if (nextService !== 'all') params.set('serviceId', nextService);
    if (nextRange !== 'all') params.set('range', nextRange);
    setSearchParams(params, { replace: true });
  };

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['incidents'] });
    void queryClient.invalidateQueries({ queryKey: ['analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['services'] });
    void queryClient.invalidateQueries({ queryKey: ['service'] });
  };

  const acknowledgeMutation = useMutation({
    mutationFn: (incident: Incident) => incidentsApi.acknowledge(incident.id),
    onSuccess: (updated) => {
      invalidate();
      toast.success('Incident acknowledged', {
        description: updated.serviceName ? `${updated.serviceName} is being investigated.` : undefined,
      });
    },
    onError: (error) => {
      invalidate();
      toast.error('Could not acknowledge incident', {
        description: getErrorMessage(error, 'Try again.'),
      });
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (incident: Incident) => incidentsApi.resolve(incident.id),
    onSuccess: (updated) => {
      setResolveTarget(null);
      invalidate();
      toast.success('Incident resolved', {
        description: updated.serviceName ? `${updated.serviceName} incident closed.` : undefined,
      });
    },
    onError: (error) => {
      setResolveTarget(null);
      invalidate();
      toast.error('Could not resolve incident', {
        description: getErrorMessage(error, 'Try again.'),
      });
    },
  });

  const incidents = incidentsQuery.data?.items ?? [];
  const pagination = incidentsQuery.data?.pagination;
  const services = servicesQuery.data?.items ?? [];
  const detailIncident = detailId ? (incidents.find((incident) => incident.id === detailId) ?? null) : null;

  const hasActiveFilters = status !== 'all' || serviceId !== 'all' || range !== 'all';
  const isRefreshing = incidentsQuery.isFetching && !incidentsQuery.isPending;

  const clearFilters = () => {
    setStatus('all');
    setServiceId('all');
    setRange('all');
    setPage(1);
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations"
        title="Incidents"
        description="Failures open an incident automatically when a check goes down, and stay open until the service recovers or you resolve them."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void incidentsQuery.refetch()}
            disabled={incidentsQuery.isFetching}
          >
            <RefreshCw className={cn(isRefreshing && 'animate-spin')} aria-hidden />
            Refresh
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 xl:flex-row xl:items-center xl:justify-between">
          <div
            role="group"
            aria-label="Filter by incident status"
            className="inline-flex w-fit flex-wrap items-center rounded-md border border-border bg-muted/50 p-0.5"
          >
            {STATUS_TABS.map((tab) => {
              const active = tab.value === status;
              return (
                <button
                  key={tab.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setStatus(tab.value);
                    setPage(1);
                  }}
                  className={cn(
                    'rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                    active
                      ? 'bg-card text-foreground shadow-card'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={serviceId}
              onValueChange={(value) => {
                setServiceId(value);
                setPage(1);
                syncParams({ serviceId: value });
              }}
            >
              <SelectTrigger size="sm" className="w-[188px] text-[13px]" aria-label="Filter by service">
                <SelectValue placeholder="All services" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All services</SelectItem>
                {services.map((service) => (
                  <SelectItem key={service.id} value={service.id}>
                    {service.name}
                  </SelectItem>
                ))}
                {serviceId !== 'all' && !services.some((service) => service.id === serviceId) && (
                  <SelectItem value={serviceId}>Selected service</SelectItem>
                )}
              </SelectContent>
            </Select>

            <Select
              value={range}
              onValueChange={(value) => {
                const next = value as AnalyticsRange | 'all';
                setRange(next);
                setPage(1);
                syncParams({ range: next });
              }}
            >
              <SelectTrigger size="sm" className="w-[148px] text-[13px]" aria-label="Filter by start time">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RANGE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <X aria-hidden /> Clear filters
              </Button>
            )}
          </div>
        </div>

        {incidentsQuery.isPending ? (
          <div className="space-y-3 p-4" aria-hidden>
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="rounded-lg border border-border/70 p-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="h-3.5 w-32" />
                </div>
                <Skeleton className="mt-3 h-3 w-2/3" />
                <Skeleton className="mt-2 h-3 w-44" />
              </div>
            ))}
            <span className="sr-only" role="status">
              Loading incidents…
            </span>
          </div>
        ) : incidentsQuery.isError ? (
          <ErrorState
            title="Could not load incidents"
            message={getErrorMessage(
              incidentsQuery.error,
              'The CloudPulse API did not respond. Check that the server is running and try again.',
            )}
            onRetry={() => void incidentsQuery.refetch()}
            retrying={incidentsQuery.isFetching}
          />
        ) : incidents.length === 0 ? (
          hasActiveFilters ? (
            <EmptyState
              icon={Search}
              title="No incidents match these filters"
              description="Try a different status, service or time window to see more incidents."
              action={
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={CheckCheck}
              title="No incidents recorded"
              description="When a monitored service fails its check, CloudPulse opens an incident here with the failure reason and resolution timeline."
            />
          )
        ) : (
          <div className={cn('transition-opacity', isRefreshing && 'opacity-70')}>
            <ul className="divide-y divide-border">
              {incidents.map((incident) => {
                const acknowledging =
                  acknowledgeMutation.isPending && acknowledgeMutation.variables?.id === incident.id;
                const resolving =
                  resolveMutation.isPending && resolveMutation.variables?.id === incident.id;
                return (
                  <li key={incident.id} className="p-4 sm:px-5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <IncidentStatusBadge status={incident.status} />
                          <Link
                            to={`/services/${incident.serviceId}`}
                            className="text-[13px] font-semibold text-foreground hover:text-primary hover:underline"
                          >
                            {incident.serviceName ?? 'Unknown service'}
                          </Link>
                          {incident.errorType && (
                            <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                              {incident.errorType.replace(/_/g, ' ')}
                            </span>
                          )}
                        </div>

                        <p className="break-words text-[13px] leading-relaxed text-foreground">
                          {incident.lastError ?? incident.failureReason}
                        </p>
                        {incident.lastError && incident.lastError !== incident.failureReason && (
                          <p className="break-words text-xs text-muted-foreground">
                            First failure: {incident.failureReason}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1" title={formatDateTime(incident.startedAt)}>
                            <Clock className="size-3" aria-hidden />
                            Started {formatRelativeTime(incident.startedAt)}
                          </span>
                          <span className="font-numeric">
                            {incident.failureCount} failed{' '}
                            {incident.failureCount === 1 ? 'check' : 'checks'}
                          </span>
                          {incident.resolvedAt ? (
                            <span className="font-numeric" title={formatDateTime(incident.resolvedAt)}>
                              Resolved {formatRelativeTime(incident.resolvedAt)}
                              {incident.durationSec !== null
                                ? ` · lasted ${formatDuration(incident.durationSec)}`
                                : ''}
                            </span>
                          ) : incident.acknowledgedAt ? (
                            <span className="font-numeric" title={formatDateTime(incident.acknowledgedAt)}>
                              Acknowledged {formatRelativeTime(incident.acknowledgedAt)}
                            </span>
                          ) : (
                            <span>Not yet acknowledged</span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button variant="ghost" size="sm" onClick={() => setDetailId(incident.id)}>
                          <Eye aria-hidden /> Details
                        </Button>
                        {incident.active && incident.status === 'open' && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={acknowledging}
                            onClick={() => acknowledgeMutation.mutate(incident)}
                          >
                            <BellRing aria-hidden />
                            {acknowledging ? 'Acknowledging…' : 'Acknowledge'}
                          </Button>
                        )}
                        {incident.active && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={resolving}
                            onClick={() => setResolveTarget(incident)}
                          >
                            <CheckCheck aria-hidden />
                            {resolving ? 'Resolving…' : 'Resolve'}
                          </Button>
                        )}
                      </div>
                    </div>

                    {incident.active && incident.status === 'acknowledged' && (
                      <p className="mt-3 rounded-md border border-status-degraded/25 bg-status-degraded/10 px-3 py-1.5 text-[12px] text-status-degraded">
                        Acknowledged — monitoring continues and the incident resolves automatically once
                        checks recover.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            {pagination && (
              <PaginationBar pagination={pagination} onPageChange={setPage} itemLabel="incident" />
            )}
          </div>
        )}
      </Card>

      {/* Incident detail */}
      <Dialog
        open={Boolean(detailIncident)}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        <DialogContent className="max-w-xl">
          {detailIncident && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {detailIncident.serviceName ?? 'Incident'}
                  <IncidentStatusBadge status={detailIncident.status} />
                </DialogTitle>
                <DialogDescription>
                  Opened {formatDateTime(detailIncident.startedAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="rounded-lg border border-border bg-muted/40 p-3.5">
                  <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    Failure
                  </p>
                  <p className="mt-1 break-words text-[13px] leading-relaxed text-foreground">
                    {detailIncident.failureReason}
                  </p>
                  {detailIncident.lastError && detailIncident.lastError !== detailIncident.failureReason && (
                    <p className="mt-2 break-words text-xs text-muted-foreground">
                      Latest error: {detailIncident.lastError}
                    </p>
                  )}
                </div>

                <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <DetailRow label="Started">
                    {formatDateTime(detailIncident.startedAt)}
                    <span className="block text-xs text-muted-foreground">
                      {formatRelativeTime(detailIncident.startedAt)}
                    </span>
                  </DetailRow>
                  <DetailRow label="Last failed check">
                    {formatDateTime(detailIncident.lastFailedAt)}
                  </DetailRow>
                  <DetailRow label="Acknowledged">
                    {detailIncident.acknowledgedAt
                      ? formatDateTime(detailIncident.acknowledgedAt)
                      : 'Not acknowledged'}
                  </DetailRow>
                  <DetailRow label="Resolved">
                    {detailIncident.resolvedAt ? formatDateTime(detailIncident.resolvedAt) : 'Still active'}
                  </DetailRow>
                  <DetailRow label="Duration">
                    {detailIncident.durationSec !== null
                      ? formatDuration(detailIncident.durationSec)
                      : 'Ongoing'}
                  </DetailRow>
                  <DetailRow label="Failed checks">
                    <span className="font-numeric">{detailIncident.failureCount}</span>
                  </DetailRow>
                  <DetailRow label="Error type">
                    {detailIncident.errorType ? (
                      <span className="font-mono text-xs">{detailIncident.errorType}</span>
                    ) : (
                      '—'
                    )}
                  </DetailRow>
                  <DetailRow label="Service">
                    <Link
                      to={`/services/${detailIncident.serviceId}`}
                      onClick={() => setDetailId(null)}
                      className="text-primary hover:underline"
                    >
                      Open service
                    </Link>
                  </DetailRow>
                </dl>
              </div>

              {detailIncident.active && (
                <DialogFooter>
                  {detailIncident.status === 'open' && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={acknowledgeMutation.isPending}
                      onClick={() => acknowledgeMutation.mutate(detailIncident)}
                    >
                      <BellRing aria-hidden /> Acknowledge
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => {
                      setDetailId(null);
                      setResolveTarget(detailIncident);
                    }}
                  >
                    <CheckCheck aria-hidden /> Resolve incident
                  </Button>
                </DialogFooter>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Resolve confirmation */}
      <AlertDialog
        open={Boolean(resolveTarget)}
        onOpenChange={(open) => {
          if (!open && !resolveMutation.isPending) setResolveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Resolve this incident?</AlertDialogTitle>
            <AlertDialogDescription>
              The incident is marked resolved with the current time and closed. The service status
              stays as last observed; if the next check still fails, a new incident will be opened.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resolveMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={resolveMutation.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (resolveTarget) resolveMutation.mutate(resolveTarget);
              }}
            >
              {resolveMutation.isPending ? 'Resolving…' : 'Resolve incident'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
