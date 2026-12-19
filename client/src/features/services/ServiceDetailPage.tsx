import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  ArrowLeft,
  CircleCheck,
  ExternalLink,
  Gauge,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Server,
  Siren,
  Timer,
  Trash2,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { RangeTabs } from '@/components/shared/range-tabs';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { ChecksTable } from '@/components/shared/checks-table';
import {
  IncidentStatusBadge,
  SERVICE_STATUS_LABELS,
  StatusBadge,
} from '@/components/shared/status-badge';
import {
  AvailabilityChart,
  OutcomeBarsChart,
  ResponseTimeChart,
} from '@/components/charts/trend-charts';
import { ServiceFormDialog } from '@/features/services/ServiceFormDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  formatBucketLabel,
  formatDateTime,
  formatDuration,
  formatInterval,
  formatPercent,
  formatRelativeTime,
  formatResponseTime,
  HOSTED_SCHEDULE_NOTICE,
} from '@/lib/format';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { isApiError } from '@/services/api';
import { analyticsApi } from '@/services/analytics';
import { incidentsApi } from '@/services/incidents';
import { monitoringApi } from '@/services/monitoring';
import { servicesApi } from '@/services/services';
import type { AnalyticsRange, CheckStatus, Incident, Service } from '@/types/api';

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

const CHECK_STATUS_FILTERS: { value: CheckStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All results' },
  { value: 'up', label: 'Up' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'down', label: 'Down' },
];

function ConfigRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-right text-[13px] font-medium text-foreground">{children}</dd>
    </div>
  );
}

export default function ServiceDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const hasValidId = OBJECT_ID.test(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [range, setRange] = useState<AnalyticsRange>('24h');
  const [checkStatus, setCheckStatus] = useState<CheckStatus | 'all'>('all');
  const [checksPage, setChecksPage] = useState(1);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [incidentTarget, setIncidentTarget] = useState<Incident | null>(null);

  const serviceQuery = useQuery({
    queryKey: ['service', id],
    queryFn: () => servicesApi.get(id),
    enabled: hasValidId,
    retry: false,
  });
  const serviceLoaded = Boolean(serviceQuery.data);
  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview', range, id],
    queryFn: () => analyticsApi.overview({ range, serviceId: id }),
    enabled: serviceLoaded,
    placeholderData: keepPreviousData,
  });
  const trendsQuery = useQuery({
    queryKey: ['analytics', 'trends', range, id],
    queryFn: () => analyticsApi.trends({ range, serviceId: id }),
    enabled: serviceLoaded,
    placeholderData: keepPreviousData,
  });
  const checksQuery = useQuery({
    queryKey: ['checks', 'service', id, checksPage, checkStatus],
    queryFn: () =>
      monitoringApi.listServiceChecks(id, {
        page: checksPage,
        limit: 10,
        status: checkStatus === 'all' ? undefined : checkStatus,
      }),
    enabled: serviceLoaded,
    placeholderData: keepPreviousData,
  });
  const incidentsQuery = useQuery({
    queryKey: ['incidents', 'service', id],
    queryFn: () => incidentsApi.list({ serviceId: id, limit: 5 }),
    enabled: serviceLoaded,
  });

  const invalidateService = () => {
    void queryClient.invalidateQueries({ queryKey: ['services'] });
    void queryClient.invalidateQueries({ queryKey: ['service', id] });
    void queryClient.invalidateQueries({ queryKey: ['checks'] });
    void queryClient.invalidateQueries({ queryKey: ['incidents'] });
    void queryClient.invalidateQueries({ queryKey: ['analytics'] });
  };

  const toggleMutation = useMutation({
    mutationFn: (service: Service) =>
      servicesApi.update(service.id, { monitoringEnabled: !service.monitoringEnabled }),
    onSuccess: (updated) => {
      invalidateService();
      toast.success(updated.monitoringEnabled ? 'Monitoring resumed' : 'Monitoring paused', {
        description: updated.monitoringEnabled
          ? `${updated.name} is queued for a check.`
          : `${updated.name} keeps its history but will not be checked.`,
      });
    },
    onError: (error) => {
      toast.error('Could not update monitoring', { description: getErrorMessage(error, 'Try again.') });
    },
  });

  const checkMutation = useMutation({
    mutationFn: (service: Service) => servicesApi.checkNow(service.id),
    onSuccess: (result) => {
      invalidateService();
      const { service, check } = result;
      if (service.status === 'down') {
        toast.error(`${service.name} is down`, {
          description: check.error ?? 'The endpoint did not respond as expected.',
        });
      } else if (service.status === 'degraded') {
        toast.warning(`${service.name} is degraded`, {
          description: `Responded with HTTP ${check.statusCode ?? '—'} in ${check.responseTimeMs} ms.`,
        });
      } else {
        toast.success(`${service.name} is operational`, {
          description: `HTTP ${check.statusCode ?? '—'} in ${check.responseTimeMs} ms.`,
        });
      }
    },
    onError: (error) => {
      toast.error('Could not run a check', { description: getErrorMessage(error, 'Try again.') });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (service: Service) => servicesApi.remove(service.id),
    onSuccess: (_data, service) => {
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['services'] });
      void queryClient.invalidateQueries({ queryKey: ['checks'] });
      void queryClient.invalidateQueries({ queryKey: ['incidents'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success('Service deleted', { description: `${service.name} was removed.` });
      navigate('/services', { replace: true });
    },
    onError: (error) => {
      toast.error('Could not delete service', { description: getErrorMessage(error, 'Try again.') });
    },
  });

  // Acknowledge / resolve are also offered from the service page's incident list.
  const acknowledgeMutation = useMutation({
    mutationFn: (incident: Incident) => incidentsApi.acknowledge(incident.id),
    onSuccess: () => {
      setIncidentTarget(null);
      invalidateService();
      toast.success('Incident acknowledged');
    },
    onError: (error) => {
      toast.error('Could not acknowledge incident', {
        description: getErrorMessage(error, 'Try again.'),
      });
    },
  });

  const resolveIncidentMutation = useMutation({
    mutationFn: (incident: Incident) => incidentsApi.resolve(incident.id),
    onSuccess: () => {
      setIncidentTarget(null);
      invalidateService();
      toast.success('Incident resolved');
    },
    onError: (error) => {
      toast.error('Could not resolve incident', {
        description: getErrorMessage(error, 'Try again.'),
      });
    },
  });

  const notFound =
    !hasValidId ||
    (serviceQuery.isError &&
      isApiError(serviceQuery.error) &&
      (serviceQuery.error.status === 404 || serviceQuery.error.status === 400));

  if (notFound) {
    return (
      <Card>
        <EmptyState
          icon={Server}
          title="Service not found"
          description="This service does not exist or is not part of your workspace."
          action={
            <Button asChild size="sm">
              <Link to="/services">
                <ArrowLeft aria-hidden /> Back to services
              </Link>
            </Button>
          }
        />
      </Card>
    );
  }

  if (serviceQuery.isError) {
    return (
      <Card>
        <ErrorState
          title="Could not load this service"
          message={getErrorMessage(
            serviceQuery.error,
            'The CloudPulse API did not respond. Check that the server is running and try again.',
          )}
          onRetry={() => void serviceQuery.refetch()}
          retrying={serviceQuery.isFetching}
        />
      </Card>
    );
  }

  if (serviceQuery.isPending) {
    return (
      <div className="space-y-6" aria-busy="true">
        <span className="sr-only" role="status">
          Loading service…
        </span>
        <div className="space-y-3">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-3 w-80" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[118px] w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-[320px] w-full rounded-xl" />
      </div>
    );
  }

  const service = serviceQuery.data;
  if (!service) return null;

  const overview = overviewQuery.data;
  const trends = trendsQuery.data;
  const granularity = trends?.granularity ?? 'hour';
  const trendPoints = trends?.points ?? [];
  const hasTrendData = trendPoints.some((point) => point.total > 0);

  const availabilitySeries = trendPoints.map((point) => ({
    label: formatBucketLabel(point.bucketStart, granularity),
    value: point.availabilityPct,
  }));
  const responseSeries = trendPoints.map((point) => ({
    label: formatBucketLabel(point.bucketStart, granularity),
    value: point.avgResponseMs,
  }));
  const outcomeSeries = trendPoints.map((point) => ({
    label: formatBucketLabel(point.bucketStart, granularity),
    up: point.up,
    degraded: point.degraded,
    down: point.down,
  }));

  const checksData = checksQuery.data;
  const checks = checksData?.items ?? [];
  const incidents = incidentsQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/services"
          className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> Services
        </Link>
        <PageHeader
          className="mt-3"
          eyebrow="Service"
          title={service.name}
          description={service.url}
          actions={
            <>
              <Button
                size="sm"
                onClick={() => checkMutation.mutate(service)}
                disabled={!service.monitoringEnabled || checkMutation.isPending}
                title={!service.monitoringEnabled ? 'Resume monitoring to run a check' : undefined}
              >
                <Activity aria-hidden />
                {checkMutation.isPending ? 'Checking…' : 'Check now'}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => toggleMutation.mutate(service)}
                disabled={toggleMutation.isPending}
              >
                {service.monitoringEnabled ? <Pause aria-hidden /> : <Play aria-hidden />}
                {service.monitoringEnabled ? 'Pause' : 'Resume'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-status-down hover:bg-status-down/10 hover:text-status-down"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 aria-hidden /> Delete
              </Button>
            </>
          }
        />
      </div>

      {/* Current state strip */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={service.status} />
            <span className="text-[13px] text-muted-foreground">
              {service.status === 'paused' || !service.monitoringEnabled
                ? 'Monitoring is paused — no scheduled checks will run.'
                : `${SERVICE_STATUS_LABELS[service.status]}. ${
                    service.lastError
                      ? service.lastError
                      : service.lastStatusCode !== null
                        ? `Last response HTTP ${service.lastStatusCode}.`
                        : 'Waiting for the first check.'
                  }`}
            </span>
          </div>
          <a
            href={service.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded font-mono text-xs text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:self-auto"
          >
            Open endpoint <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </div>
        {service.activeIncidentId && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-status-down/25 bg-status-down/10 px-3 py-2 text-[13px] text-status-down">
            <Siren className="size-4 shrink-0" aria-hidden />
            An incident is currently active for this service.
            <Link to="/incidents" className="ml-auto shrink-0 font-medium underline-offset-2 hover:underline">
              View incidents
            </Link>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label={`Availability · ${range}`}
          icon={Gauge}
          tone="primary"
          loading={overviewQuery.isPending}
          value={overview ? formatPercent(overview.checks.availabilityPct) : '—'}
          hint={
            overview
              ? overview.checks.total > 0
                ? `${overview.checks.total} checks in this window`
                : 'No checks recorded in this window'
              : undefined
          }
        />
        <StatCard
          label={`Avg response · ${range}`}
          icon={Timer}
          loading={overviewQuery.isPending}
          value={overview ? formatResponseTime(overview.checks.avgResponseMs) : '—'}
          hint="Across reachable checks only"
        />
        <StatCard
          label="Checks by outcome"
          icon={Activity}
          loading={overviewQuery.isPending}
          value={overview ? overview.checks.total : '—'}
          hint={
            overview
              ? `${overview.checks.up} up · ${overview.checks.degraded} degraded · ${overview.checks.down} down`
              : undefined
          }
        />
        <StatCard
          label="Active incidents"
          icon={Siren}
          tone={overview && overview.incidents.active > 0 ? 'down' : 'operational'}
          loading={overviewQuery.isPending}
          value={overview ? overview.incidents.active : '—'}
          hint={
            overview
              ? `${overview.incidents.openedInRange} opened · ${overview.incidents.resolvedInRange} resolved in ${range}`
              : undefined
          }
        />
      </div>

      {/* Performance charts */}
      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle>Performance</CardTitle>
            <CardDescription>
              Aggregated from recorded checks. Empty buckets are left blank rather than plotted as
              zero.
            </CardDescription>
          </div>
          <RangeTabs value={range} onChange={setRange} label="Performance time range" />
        </CardHeader>
        <CardContent className="pt-4">
          {trendsQuery.isError ? (
            <ErrorState
              compact
              title="Could not load performance data"
              message={getErrorMessage(trendsQuery.error, 'Unable to reach the API.')}
              onRetry={() => void trendsQuery.refetch()}
              retrying={trendsQuery.isFetching}
            />
          ) : trendsQuery.isPending ? (
            <div className="grid gap-6 lg:grid-cols-2" aria-hidden>
              <Skeleton className="h-[220px] w-full" />
              <Skeleton className="h-[220px] w-full" />
            </div>
          ) : !hasTrendData ? (
            <EmptyState
              compact
              icon={Activity}
              title="No checks in this window"
              description="Charts appear once the scheduler or a manual check records results for this service."
            />
          ) : (
            <div className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    Availability
                  </h3>
                  <AvailabilityChart
                    data={availabilitySeries}
                    ariaLabel={`Availability percentage per ${granularity} for ${service.name}`}
                  />
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    Response time
                  </h3>
                  <ResponseTimeChart
                    data={responseSeries}
                    ariaLabel={`Average response time per ${granularity} for ${service.name}`}
                  />
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  Check outcomes
                </h3>
                <OutcomeBarsChart
                  data={outcomeSeries}
                  height={180}
                  ariaLabel={`Up, degraded and down check counts per ${granularity} for ${service.name}`}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        {/* Configuration */}
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
            <CardDescription>Probe schedule and thresholds for this endpoint.</CardDescription>
          </CardHeader>
          <CardContent className="pt-3">
            <dl className="divide-y divide-border">
              <ConfigRow label="Monitoring">
                <span className={service.monitoringEnabled ? 'text-status-operational' : 'text-status-paused'}>
                  {service.monitoringEnabled ? 'Enabled' : 'Paused'}
                </span>
              </ConfigRow>
              <ConfigRow label="Interval">
                {service.monitoringEnabled ? formatInterval(service.intervalSec) : 'Paused'}
              </ConfigRow>
              <ConfigRow label="Timeout">{service.timeoutMs / 1000} s</ConfigRow>
              <ConfigRow label="Slow threshold">{formatResponseTime(service.slowThresholdMs)}</ConfigRow>
              <ConfigRow label="Last check">
                <span title={formatDateTime(service.lastCheckAt)}>
                  {formatRelativeTime(service.lastCheckAt)}
                </span>
              </ConfigRow>
              <ConfigRow label="Next check">
                {service.monitoringEnabled ? (
                  <span title={formatDateTime(service.nextCheckAt)}>
                    {formatRelativeTime(service.nextCheckAt)}
                  </span>
                ) : (
                  'Paused'
                )}
              </ConfigRow>
              <ConfigRow label="Status changed">
                <span title={formatDateTime(service.lastStatusChangeAt)}>
                  {formatRelativeTime(service.lastStatusChangeAt)}
                </span>
              </ConfigRow>
              <ConfigRow label="Consecutive failures">
                <span className="font-numeric">{service.consecutiveFailures}</span>
              </ConfigRow>
              <ConfigRow label="Added">
                {formatDateTime(service.createdAt)}
              </ConfigRow>
            </dl>
            <p className="mt-4 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {HOSTED_SCHEDULE_NOTICE}
            </p>
          </CardContent>
        </Card>

        {/* Check history */}
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle>Check history</CardTitle>
              <CardDescription>Every probe recorded for this service, newest first.</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Select
                value={checkStatus}
                onValueChange={(value) => {
                  setCheckStatus(value as CheckStatus | 'all');
                  setChecksPage(1);
                }}
              >
                <SelectTrigger size="sm" className="w-[132px] text-[13px]" aria-label="Filter checks by result">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHECK_STATUS_FILTERS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button asChild variant="ghost" size="sm">
                <Link to={`/history?serviceId=${service.id}`}>All history</Link>
              </Button>
            </div>
          </CardHeader>
          <div className="mt-4">
            {checksQuery.isError ? (
              <ErrorState
                compact
                title="Could not load check history"
                message={getErrorMessage(checksQuery.error, 'Unable to reach the API.')}
                onRetry={() => void checksQuery.refetch()}
                retrying={checksQuery.isFetching}
              />
            ) : checksQuery.isPending ? (
              <div className="space-y-2.5 p-4" aria-hidden>
                {Array.from({ length: 5 }).map((_, index) => (
                  <Skeleton key={index} className="h-10 w-full" />
                ))}
              </div>
            ) : checks.length === 0 ? (
              <EmptyState
                compact
                icon={RefreshCw}
                title={checkStatus === 'all' ? 'No checks recorded yet' : 'No checks match this filter'}
                description={
                  checkStatus === 'all'
                    ? 'Run a manual check or wait for the scheduler to probe this service.'
                    : 'Try another result filter to see more recorded probes.'
                }
                action={
                  checkStatus !== 'all' ? (
                    <Button variant="outline" size="sm" onClick={() => setCheckStatus('all')}>
                      Clear filter
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className={cn('transition-opacity', checksQuery.isFetching && 'opacity-70')}>
                <ChecksTable checks={checks} />
                {checksData?.pagination && (
                  <PaginationBar
                    pagination={checksData.pagination}
                    onPageChange={setChecksPage}
                    itemLabel="check"
                  />
                )}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Service incidents */}
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3">
          <div>
            <CardTitle>Incidents</CardTitle>
            <CardDescription>Recent failures recorded for {service.name}.</CardDescription>
          </div>
          <Button asChild variant="ghost" size="sm" className="-mr-1 -mt-1">
            <Link to={`/incidents?serviceId=${service.id}`}>All incidents</Link>
          </Button>
        </CardHeader>
        <CardContent className="pt-4">
          {incidentsQuery.isError ? (
            <ErrorState
              compact
              title="Could not load incidents"
              message={getErrorMessage(incidentsQuery.error, 'Unable to reach the API.')}
              onRetry={() => void incidentsQuery.refetch()}
              retrying={incidentsQuery.isFetching}
            />
          ) : incidentsQuery.isPending ? (
            <div className="space-y-3" aria-hidden>
              {Array.from({ length: 2 }).map((_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
              ))}
            </div>
          ) : incidents.length === 0 ? (
            <EmptyState
              compact
              icon={CircleCheck}
              title="No incidents recorded"
              description="CloudPulse opens an incident whenever a check fails, and resolves it automatically once the service recovers."
            />
          ) : (
            <ul className="divide-y divide-border">
              {incidents.map((incident) => (
                <li
                  key={incident.id}
                  className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <IncidentStatusBadge status={incident.status} />
                      <span
                        className="font-numeric text-xs text-muted-foreground"
                        title={formatDateTime(incident.startedAt)}
                      >
                        Started {formatRelativeTime(incident.startedAt)}
                      </span>
                      <span className="font-numeric text-xs text-muted-foreground">
                        · {incident.failureCount} failed{' '}
                        {incident.failureCount === 1 ? 'check' : 'checks'}
                      </span>
                    </div>
                    <p
                      className="mt-1.5 truncate text-[13px] text-foreground"
                      title={incident.failureReason}
                    >
                      {incident.lastError ?? incident.failureReason}
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {incident.resolvedAt
                        ? `Resolved ${formatRelativeTime(incident.resolvedAt)}${
                            incident.durationSec !== null
                              ? ` · lasted ${formatDuration(incident.durationSec)}`
                              : ''
                          }`
                        : incident.acknowledgedAt
                          ? `Acknowledged ${formatRelativeTime(incident.acknowledgedAt)}`
                          : 'Not yet acknowledged'}
                    </p>
                  </div>
                  {incident.active && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {incident.status === 'open' && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={acknowledgeMutation.isPending}
                          onClick={() => acknowledgeMutation.mutate(incident)}
                        >
                          Acknowledge
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={resolveIncidentMutation.isPending}
                        onClick={() => setIncidentTarget(incident)}
                      >
                        Resolve
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <ServiceFormDialog
        key={`${editOpen ? 'open' : 'closed'}-${service.id}`}
        open={editOpen}
        onOpenChange={setEditOpen}
        service={service}
        onSaved={() => invalidateService()}
      />

      <AlertDialog open={deleteOpen} onOpenChange={(open) => !deleteMutation.isPending && setDeleteOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{service.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the service from monitoring. Its recorded checks and incidents will no
              longer appear in your workspace. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault();
                deleteMutation.mutate(service);
              }}
            >
              {deleteMutation.isPending ? 'Deleting…' : 'Delete service'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(incidentTarget)}
        onOpenChange={(open) => {
          if (!open && !resolveIncidentMutation.isPending) setIncidentTarget(null);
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
            <AlertDialogCancel disabled={resolveIncidentMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={resolveIncidentMutation.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (incidentTarget) resolveIncidentMutation.mutate(incidentTarget);
              }}
            >
              {resolveIncidentMutation.isPending ? 'Resolving…' : 'Resolve incident'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
