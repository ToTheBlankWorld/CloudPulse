import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { keepPreviousData } from '@tanstack/react-query';
import {
  Activity,
  ArrowRight,
  CircleCheck,
  Gauge,
  Plus,
  RefreshCw,
  Server,
  Siren,
  Timer,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { RangeTabs } from '@/components/shared/range-tabs';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import {
  CheckStatusBadge,
  IncidentStatusBadge,
  StatusDot,
  SERVICE_STATUS_LABELS,
} from '@/components/shared/status-badge';
import { AvailabilityChart } from '@/components/charts/trend-charts';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  formatBucketLabel,
  formatDateTime,
  formatPercent,
  formatRelativeTime,
  formatResponseTime,
} from '@/lib/format';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { analyticsApi } from '@/services/analytics';
import { incidentsApi } from '@/services/incidents';
import { monitoringApi } from '@/services/monitoring';
import { servicesApi } from '@/services/services';
import type { AnalyticsRange, ServiceStatus } from '@/types/api';

const HEALTH_ORDER: ServiceStatus[] = ['operational', 'degraded', 'down', 'unknown', 'paused'];
const HEALTH_BAR: Record<ServiceStatus, string> = {
  operational: 'bg-status-operational',
  degraded: 'bg-status-degraded',
  down: 'bg-status-down',
  unknown: 'bg-status-unknown',
  paused: 'bg-status-paused',
};

export default function OverviewPage() {
  const [range, setRange] = useState<AnalyticsRange>('24h');

  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview', range],
    queryFn: () => analyticsApi.overview({ range }),
    placeholderData: keepPreviousData,
  });
  const trendsQuery = useQuery({
    queryKey: ['analytics', 'trends', range],
    queryFn: () => analyticsApi.trends({ range }),
    placeholderData: keepPreviousData,
  });
  const incidentsQuery = useQuery({
    queryKey: ['incidents', 'active', 5],
    queryFn: () => incidentsApi.list({ active: 'true', limit: 5 }),
  });
  const checksQuery = useQuery({
    queryKey: ['checks', 'recent', 6],
    queryFn: () => monitoringApi.listChecks({ limit: 6 }),
  });
  const servicesQuery = useQuery({
    queryKey: ['services', 'overview'],
    queryFn: () => servicesApi.list({ limit: 6, sort: 'lastCheckAt', order: 'asc' }),
  });

  const overview = overviewQuery.data;
  const isFetching =
    overviewQuery.isFetching ||
    trendsQuery.isFetching ||
    incidentsQuery.isFetching ||
    checksQuery.isFetching ||
    servicesQuery.isFetching;

  const refreshAll = () => {
    void overviewQuery.refetch();
    void trendsQuery.refetch();
    void incidentsQuery.refetch();
    void checksQuery.refetch();
    void servicesQuery.refetch();
  };

  const trendPoints = useMemo(() => {
    const trends = trendsQuery.data;
    if (!trends) return [];
    return trends.points.map((point) => ({
      label: formatBucketLabel(point.bucketStart, trends.granularity),
      value: point.availabilityPct,
    }));
  }, [trendsQuery.data]);

  const hasTrendData = Boolean(trendsQuery.data?.points.some((point) => point.total > 0));
  const serviceTotal = overview?.services.total ?? 0;
  const activeIncidents = incidentsQuery.data?.items ?? [];
  const recentChecks = checksQuery.data?.items ?? [];
  const attentionServices = (servicesQuery.data?.items ?? []).filter(
    (service) => service.status === 'down' || service.status === 'degraded',
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations"
        title="Overview"
        description="Live operational health across every endpoint CloudPulse monitors for your workspace."
        actions={
          <>
            <RangeTabs value={range} onChange={setRange} label="Overview time range" />
            <Button variant="outline" size="sm" onClick={refreshAll} disabled={isFetching}>
              <RefreshCw className={cn(isFetching && 'animate-spin')} aria-hidden />
              Refresh
            </Button>
          </>
        }
      />

      {overviewQuery.isError ? (
        <Card>
          <ErrorState
            title="Could not load your overview"
            message={getErrorMessage(
              overviewQuery.error,
              'The CloudPulse API did not respond. Check that the server is running and try again.',
            )}
            onRetry={() => void overviewQuery.refetch()}
            retrying={overviewQuery.isFetching}
          />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Availability"
              icon={Gauge}
              tone="primary"
              loading={overviewQuery.isPending}
              value={overview ? formatPercent(overview.checks.availabilityPct) : '—'}
              hint={
                overview
                  ? overview.checks.total > 0
                    ? `${overview.checks.total} checks · ${overview.checks.down} down · ${overview.checks.degraded} degraded`
                    : 'No checks recorded in this window yet'
                  : undefined
              }
            />
            <StatCard
              label="Avg response time"
              icon={Timer}
              loading={overviewQuery.isPending}
              value={overview ? formatResponseTime(overview.checks.avgResponseMs) : '—'}
              hint="Measured across reachable checks only"
            />
            <StatCard
              label="Active incidents"
              icon={Siren}
              tone={overview && overview.incidents.active > 0 ? 'down' : 'operational'}
              loading={overviewQuery.isPending}
              value={overview ? overview.incidents.active : '—'}
              hint={
                overview
                  ? `${overview.incidents.openedInRange} opened · ${overview.incidents.resolvedInRange} resolved in range`
                  : undefined
              }
            />
            <StatCard
              label="Monitored services"
              icon={Server}
              loading={overviewQuery.isPending}
              value={overview ? overview.services.total : '—'}
              hint={
                overview
                  ? `${overview.services.enabled} enabled · ${overview.services.paused} paused`
                  : undefined
              }
            />
          </div>

          {overview && serviceTotal === 0 ? (
            <Card>
              <EmptyState
                icon={Server}
                title="No services monitored yet"
                description="Add your first HTTP or HTTPS endpoint. CloudPulse checks it on a real schedule and records availability, response time and incidents here."
                action={
                  <Button asChild size="sm">
                    <Link to="/services">
                      <Plus aria-hidden /> Add your first service
                    </Link>
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                {/* Service health distribution */}
                <Card>
                  <CardHeader className="flex-row items-start justify-between gap-3">
                    <div>
                      <CardTitle>Service health</CardTitle>
                      <CardDescription>Current status of your monitored endpoints.</CardDescription>
                    </div>
                    <Button asChild variant="ghost" size="sm" className="-mr-1 -mt-1">
                      <Link to="/services">
                        Manage <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="pt-4">
                    {overviewQuery.isPending ? (
                      <div className="space-y-3" aria-hidden>
                        {Array.from({ length: 5 }).map((_, index) => (
                          <Skeleton key={index} className="h-7 w-full" />
                        ))}
                      </div>
                    ) : overview ? (
                      <ul className="space-y-3">
                        {HEALTH_ORDER.map((status) => {
                          const count = overview.services.byStatus[status] ?? 0;
                          const share = serviceTotal > 0 ? Math.round((count / serviceTotal) * 100) : 0;
                          return (
                            <li key={status} className="flex items-center gap-3">
                              <span className="flex w-[132px] shrink-0 items-center gap-2 text-[13px] text-foreground">
                                <StatusDot status={status} />
                                {SERVICE_STATUS_LABELS[status]}
                              </span>
                              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                                <div
                                  className={cn('h-full rounded-full transition-all', HEALTH_BAR[status])}
                                  style={{ width: `${share}%` }}
                                />
                              </div>
                              <span className="font-numeric w-8 shrink-0 text-right text-[13px] font-medium text-foreground">
                                {count}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {attentionServices.length > 0 && (
                      <div className="mt-4 rounded-lg border border-status-down/25 bg-status-down/5 px-3.5 py-3">
                        <p className="text-xs font-medium text-status-down">Needs attention</p>
                        <ul className="mt-2 space-y-1.5">
                          {attentionServices.map((service) => (
                            <li key={service.id} className="flex items-center justify-between gap-3 text-[13px]">
                              <Link
                                to={`/services/${service.id}`}
                                className="min-w-0 truncate font-medium text-foreground hover:text-primary hover:underline"
                              >
                                {service.name}
                              </Link>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {service.lastError ?? SERVICE_STATUS_LABELS[service.status]}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Active incidents */}
                <Card className="flex flex-col">
                  <CardHeader className="flex-row items-start justify-between gap-3">
                    <div>
                      <CardTitle>Active incidents</CardTitle>
                      <CardDescription>Unresolved failures ranked by recency.</CardDescription>
                    </div>
                    <Button asChild variant="ghost" size="sm" className="-mr-1 -mt-1">
                      <Link to="/incidents">
                        All incidents <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="flex-1 pt-4">
                    {incidentsQuery.isPending ? (
                      <div className="space-y-3" aria-hidden>
                        {Array.from({ length: 3 }).map((_, index) => (
                          <Skeleton key={index} className="h-14 w-full" />
                        ))}
                      </div>
                    ) : incidentsQuery.isError ? (
                      <ErrorState
                        compact
                        title="Could not load incidents"
                        message={getErrorMessage(incidentsQuery.error, 'Unable to reach the API.')}
                        onRetry={() => void incidentsQuery.refetch()}
                        retrying={incidentsQuery.isFetching}
                      />
                    ) : activeIncidents.length === 0 ? (
                      <EmptyState
                        compact
                        icon={CircleCheck}
                        title="No active incidents"
                        description="Every monitored service is currently responding without an unresolved failure."
                      />
                    ) : (
                      <ul className="divide-y divide-border">
                        {activeIncidents.map((incident) => (
                          <li key={incident.id} className="py-3 first:pt-0 last:pb-0">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <Link
                                  to="/incidents"
                                  className="truncate text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                                >
                                  {incident.serviceName ?? 'Unknown service'}
                                </Link>
                                <p
                                  className="mt-0.5 truncate text-xs text-muted-foreground"
                                  title={incident.lastError ?? incident.failureReason}
                                >
                                  {incident.lastError ?? incident.failureReason}
                                </p>
                              </div>
                              <IncidentStatusBadge status={incident.status} />
                            </div>
                            <p className="mt-1.5 text-[11px] text-muted-foreground">
                              Started {formatRelativeTime(incident.startedAt)} · {incident.failureCount}{' '}
                              failed {incident.failureCount === 1 ? 'check' : 'checks'}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                {/* Recent checks */}
                <Card className="flex flex-col">
                  <CardHeader className="flex-row items-start justify-between gap-3">
                    <div>
                      <CardTitle>Recent checks</CardTitle>
                      <CardDescription>The latest probes recorded by the monitor.</CardDescription>
                    </div>
                    <Button asChild variant="ghost" size="sm" className="-mr-1 -mt-1">
                      <Link to="/history">
                        History <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="flex-1 pt-3">
                    {checksQuery.isPending ? (
                      <div className="space-y-3" aria-hidden>
                        {Array.from({ length: 4 }).map((_, index) => (
                          <Skeleton key={index} className="h-10 w-full" />
                        ))}
                      </div>
                    ) : checksQuery.isError ? (
                      <ErrorState
                        compact
                        title="Could not load checks"
                        message={getErrorMessage(checksQuery.error, 'Unable to reach the API.')}
                        onRetry={() => void checksQuery.refetch()}
                        retrying={checksQuery.isFetching}
                      />
                    ) : recentChecks.length === 0 ? (
                      <EmptyState
                        compact
                        icon={Activity}
                        title="No checks recorded yet"
                        description="Checks appear here as soon as the scheduler or a manual check probes a service."
                      />
                    ) : (
                      <ul className="divide-y divide-border">
                        {recentChecks.map((check) => (
                          <li key={check.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                            <CheckStatusBadge status={check.status} className="w-[86px] justify-center" />
                            <div className="min-w-0 flex-1">
                              <Link
                                to={`/services/${check.serviceId}`}
                                className="block truncate text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                              >
                                {check.serviceName ?? 'Service'}
                              </Link>
                              <p className="truncate text-[11px] text-muted-foreground">
                                {check.statusCode !== null
                                  ? `HTTP ${check.statusCode}`
                                  : (check.error ?? 'No response')}
                                {' · '}
                                {formatResponseTime(check.responseTimeMs)}
                              </p>
                            </div>
                            <span
                              className="shrink-0 text-[11px] text-muted-foreground"
                              title={formatDateTime(check.timestamp)}
                            >
                              {formatRelativeTime(check.timestamp)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>

                {/* Availability trend */}
                <Card className="flex flex-col">
                  <CardHeader>
                    <CardTitle>Availability trend</CardTitle>
                    <CardDescription>
                      Check availability per{' '}
                      {trendsQuery.data?.granularity === 'day' ? 'day' : 'hour'} for the selected
                      window. Empty buckets are left blank.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex-1 pt-2">
                    {trendsQuery.isPending ? (
                      <Skeleton className="h-[220px] w-full" />
                    ) : trendsQuery.isError ? (
                      <ErrorState
                        compact
                        title="Could not load the trend"
                        message={getErrorMessage(trendsQuery.error, 'Unable to reach the API.')}
                        onRetry={() => void trendsQuery.refetch()}
                        retrying={trendsQuery.isFetching}
                      />
                    ) : hasTrendData ? (
                      <AvailabilityChart
                        data={trendPoints}
                        ariaLabel="Availability percentage per time bucket"
                      />
                    ) : (
                      <EmptyState
                        compact
                        icon={Gauge}
                        title="No checks in this window"
                        description="Availability appears once the scheduler records checks for your services."
                      />
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
