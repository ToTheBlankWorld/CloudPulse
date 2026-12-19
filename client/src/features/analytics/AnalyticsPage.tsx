import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Gauge,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { RangeTabs } from '@/components/shared/range-tabs';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  AvailabilityChart,
  OutcomeBarsChart,
  ResponseTimeChart,
} from '@/components/charts/trend-charts';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  formatBucketLabel,
  formatDuration,
  formatPercent,
  formatRelativeTime,
  formatResponseTime,
} from '@/lib/format';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { analyticsApi } from '@/services/analytics';
import { servicesApi } from '@/services/services';
import type { AnalyticsRange } from '@/types/api';

export default function AnalyticsPage() {
  const [range, setRange] = useState<AnalyticsRange>('24h');
  const [serviceId, setServiceId] = useState('all');

  const scopedServiceId = serviceId === 'all' ? undefined : serviceId;

  const servicesQuery = useQuery({
    queryKey: ['services', 'filter-options'],
    queryFn: () => servicesApi.list({ limit: 100, sort: 'name', order: 'asc' }),
  });

  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview', range, scopedServiceId ?? 'all'],
    queryFn: () => analyticsApi.overview({ range, serviceId: scopedServiceId }),
    placeholderData: keepPreviousData,
  });
  const trendsQuery = useQuery({
    queryKey: ['analytics', 'trends', range, scopedServiceId ?? 'all'],
    queryFn: () => analyticsApi.trends({ range, serviceId: scopedServiceId }),
    placeholderData: keepPreviousData,
  });
  const breakdownQuery = useQuery({
    queryKey: ['analytics', 'services', range, scopedServiceId ?? 'all'],
    queryFn: () => analyticsApi.services({ range, serviceId: scopedServiceId }),
    placeholderData: keepPreviousData,
  });

  const overview = overviewQuery.data;
  const trends = trendsQuery.data;
  const breakdown = breakdownQuery.data;
  const services = servicesQuery.data?.items ?? [];

  const isFetching =
    overviewQuery.isFetching || trendsQuery.isFetching || breakdownQuery.isFetching;

  const refreshAll = () => {
    void overviewQuery.refetch();
    void trendsQuery.refetch();
    void breakdownQuery.refetch();
  };

  const granularity = trends?.granularity ?? 'hour';
  const series = useMemo(() => {
    const points = trends?.points ?? [];
    return {
      availability: points.map((point) => ({
        label: formatBucketLabel(point.bucketStart, granularity),
        value: point.availabilityPct,
      })),
      response: points.map((point) => ({
        label: formatBucketLabel(point.bucketStart, granularity),
        value: point.avgResponseMs,
      })),
      outcomes: points.map((point) => ({
        label: formatBucketLabel(point.bucketStart, granularity),
        up: point.up,
        degraded: point.degraded,
        down: point.down,
      })),
    };
  }, [trends, granularity]);

  const hasTrendData = Boolean(trends?.points.some((point) => point.total > 0));
  const bucketName = granularity === 'day' ? 'day' : 'hour';
  const selectedService = services.find((service) => service.id === serviceId);
  const noServices = overview ? overview.services.total === 0 : false;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Insights"
        title="Analytics"
        description="Availability, latency and incident trends computed with MongoDB aggregations over real recorded checks."
        actions={
          <>
            <RangeTabs value={range} onChange={setRange} label="Analytics time range" />
            <Select
              value={serviceId}
              onValueChange={(value) => setServiceId(value)}
            >
              <SelectTrigger size="sm" className="w-[184px] text-[13px]" aria-label="Scope analytics to a service">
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
            <Button
              variant="outline"
              size="sm"
              onClick={refreshAll}
              disabled={isFetching}
            >
              <RefreshCw className={cn(isFetching && 'animate-spin')} aria-hidden />
              Refresh
            </Button>
          </>
        }
      />

      {overviewQuery.isError ? (
        <Card>
          <ErrorState
            title="Could not load analytics"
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
                    ? `${overview.checks.total} checks in the last ${range}`
                    : 'No checks recorded in this window'
                  : undefined
              }
            />
            <StatCard
              label="Avg response time"
              icon={Timer}
              loading={overviewQuery.isPending}
              value={overview ? formatResponseTime(overview.checks.avgResponseMs) : '—'}
              hint="Reachable checks only — failures excluded"
            />
            <StatCard
              label="Check outcomes"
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
              label="Avg incident resolution"
              icon={ShieldCheck}
              tone={overview && overview.incidents.active > 0 ? 'down' : 'operational'}
              loading={overviewQuery.isPending}
              value={overview ? formatDuration(overview.incidents.avgResolutionSec) : '—'}
              hint={
                overview
                  ? `${overview.incidents.openedInRange} opened · ${overview.incidents.resolvedInRange} resolved · ${overview.incidents.active} active now`
                  : undefined
              }
            />
          </div>

          {noServices ? (
            <Card>
              <EmptyState
                icon={Server}
                title="Nothing to analyse yet"
                description="Add a service and let CloudPulse record a few checks. Analytics are computed only from real check results."
                action={
                  <Button asChild size="sm">
                    <Link to="/services">
                      <Plus aria-hidden /> Add a service
                    </Link>
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              {(overview || trends || breakdown) && (
                <p className="text-xs text-muted-foreground">
                  Showing {selectedService ? selectedService.name : 'all services'} ·{' '}
                  {trends
                    ? `${granularity === 'day' ? 'Daily' : 'Hourly'} buckets, times in your local timezone`
                    : 'Loading…'}
                </p>
              )}

              {trendsQuery.isError ? (
                <Card>
                  <ErrorState
                    title="Could not load trend data"
                    message={getErrorMessage(trendsQuery.error, 'Unable to reach the API.')}
                    onRetry={() => void trendsQuery.refetch()}
                    retrying={trendsQuery.isFetching}
                  />
                </Card>
              ) : trendsQuery.isPending ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-hidden>
                  <Skeleton className="h-[320px] w-full rounded-xl" />
                  <Skeleton className="h-[320px] w-full rounded-xl" />
                </div>
              ) : !hasTrendData ? (
                <Card>
                  <EmptyState
                    icon={BarChart3}
                    title="No checks in this window"
                    description="Trend charts appear once checks are recorded inside the selected range and service scope."
                  />
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card>
                    <CardHeader>
                      <CardTitle>Availability</CardTitle>
                      <CardDescription>
                        Share of checks that were reachable (up or degraded) per {bucketName}. Empty
                        buckets show no bar.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="pt-2">
                      <AvailabilityChart
                        data={series.availability}
                        ariaLabel={`Availability percentage per ${bucketName}`}
                      />
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Response time</CardTitle>
                      <CardDescription>
                        Average response time of reachable checks per {bucketName}. Empty buckets are
                        gaps, not zero.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="pt-2">
                      <ResponseTimeChart
                        data={series.response}
                        ariaLabel={`Average response time per ${bucketName}`}
                      />
                    </CardContent>
                  </Card>

                  <Card className="lg:col-span-2">
                    <CardHeader>
                      <CardTitle>Check outcomes</CardTitle>
                      <CardDescription>
                        Number of up, degraded and down checks recorded per {bucketName}.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="pt-2">
                      <OutcomeBarsChart
                        data={series.outcomes}
                        height={210}
                        ariaLabel={`Check outcome counts per ${bucketName}`}
                      />
                    </CardContent>
                  </Card>
                </div>
              )}

              <Card className="overflow-hidden">
                <CardHeader className="flex-row items-start justify-between gap-3">
                  <div>
                    <CardTitle>Service breakdown</CardTitle>
                    <CardDescription>
                      Windowed availability and latency for every service in scope.
                    </CardDescription>
                  </div>
                  <Button asChild variant="ghost" size="sm" className="-mr-1 -mt-1">
                    <Link to="/services">Manage services</Link>
                  </Button>
                </CardHeader>

                <div className="mt-4">
                  {breakdownQuery.isError ? (
                    <ErrorState
                      compact
                      title="Could not load the service breakdown"
                      message={getErrorMessage(breakdownQuery.error, 'Unable to reach the API.')}
                      onRetry={() => void breakdownQuery.refetch()}
                      retrying={breakdownQuery.isFetching}
                    />
                  ) : breakdownQuery.isPending ? (
                    <div className="space-y-2.5 p-4" aria-hidden>
                      {Array.from({ length: 4 }).map((_, index) => (
                        <Skeleton key={index} className="h-10 w-full" />
                      ))}
                    </div>
                  ) : (breakdown?.items.length ?? 0) === 0 ? (
                    <EmptyState
                      compact
                      icon={Server}
                      title="No services in scope"
                      description="Add a service or choose a different scope to see per-service analytics."
                    />
                  ) : (
                    <div className={cn('overflow-x-auto transition-opacity', breakdownQuery.isFetching && 'opacity-70')}>
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead>Service</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead className="text-right">Availability</TableHead>
                            <TableHead className="text-right">Avg response</TableHead>
                            <TableHead className="hidden sm:table-cell text-right">Checks</TableHead>
                            <TableHead className="hidden md:table-cell">Last check</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {breakdown?.items.map((item) => (
                            <TableRow key={item.serviceId}>
                              <TableCell className="max-w-[240px]">
                                <Link
                                  to={`/services/${item.serviceId}`}
                                  className="block truncate text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                                >
                                  {item.name}
                                </Link>
                                <span
                                  className="block truncate font-mono text-[11px] text-muted-foreground"
                                  title={item.url}
                                >
                                  {item.url.replace(/^https?:\/\//, '')}
                                </span>
                              </TableCell>
                              <TableCell>
                                <StatusBadge status={item.status} />
                              </TableCell>
                              <TableCell className="text-right">
                                <span className="font-numeric text-[13px] text-foreground">
                                  {formatPercent(item.checks.availabilityPct)}
                                </span>
                              </TableCell>
                              <TableCell className="text-right">
                                <span className="font-numeric text-[13px] text-foreground">
                                  {formatResponseTime(item.checks.avgResponseMs)}
                                </span>
                              </TableCell>
                              <TableCell className="hidden text-right sm:table-cell">
                                {item.checks.total > 0 ? (
                                  <>
                                    <span className="font-numeric text-[13px] text-foreground">
                                      {item.checks.total}
                                    </span>
                                    <span className="font-numeric block text-[11px] text-muted-foreground">
                                      {item.checks.up} up · {item.checks.degraded} deg ·{' '}
                                      {item.checks.down} down
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-[13px] text-muted-foreground">No checks</span>
                                )}
                              </TableCell>
                              <TableCell className="hidden md:table-cell">
                                <span
                                  className="text-[13px] text-muted-foreground"
                                  title={item.lastCheckAt ?? undefined}
                                >
                                  {formatRelativeTime(item.lastCheckAt)}
                                </span>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
