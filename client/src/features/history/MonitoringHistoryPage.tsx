import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Activity, RefreshCw, Search, X } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { ChecksTable } from '@/components/shared/checks-table';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { monitoringApi, type ListChecksParams } from '@/services/monitoring';
import { servicesApi } from '@/services/services';
import type { AnalyticsRange, CheckStatus } from '@/types/api';

const STATUS_OPTIONS: { value: CheckStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All results' },
  { value: 'up', label: 'Up' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'down', label: 'Down' },
];

const RANGE_OPTIONS: { value: AnalyticsRange | 'all'; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

function isCheckStatus(value: string | null): value is CheckStatus {
  return value === 'up' || value === 'degraded' || value === 'down';
}

function isRange(value: string | null): value is AnalyticsRange {
  return value === '24h' || value === '7d' || value === '30d';
}

export default function MonitoringHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const initialService = searchParams.get('serviceId') ?? 'all';
  const initialStatus = searchParams.get('status');
  const initialRange = searchParams.get('range');

  const [page, setPage] = useState(1);
  const [serviceId, setServiceId] = useState(initialService);
  const [status, setStatus] = useState<CheckStatus | 'all'>(
    isCheckStatus(initialStatus) ? initialStatus : 'all',
  );
  const [range, setRange] = useState<AnalyticsRange | 'all'>(
    isRange(initialRange) ? initialRange : 'all',
  );

  const syncParams = (next: {
    serviceId?: string;
    status?: CheckStatus | 'all';
    range?: AnalyticsRange | 'all';
  }) => {
    const params = new URLSearchParams();
    const nextService = next.serviceId ?? serviceId;
    const nextStatus = next.status ?? status;
    const nextRange = next.range ?? range;
    if (nextService !== 'all') params.set('serviceId', nextService);
    if (nextStatus !== 'all') params.set('status', nextStatus);
    if (nextRange !== 'all') params.set('range', nextRange);
    setSearchParams(params, { replace: true });
  };

  const servicesQuery = useQuery({
    queryKey: ['services', 'filter-options'],
    queryFn: () => servicesApi.list({ limit: 100, sort: 'name', order: 'asc' }),
  });

  const params: ListChecksParams = useMemo(
    () => ({
      page,
      limit: 20,
      serviceId: serviceId === 'all' ? undefined : serviceId,
      status: status === 'all' ? undefined : status,
      range: range === 'all' ? undefined : range,
    }),
    [page, serviceId, status, range],
  );

  const checksQuery = useQuery({
    queryKey: ['checks', 'history', params],
    queryFn: () => monitoringApi.listChecks(params),
    placeholderData: keepPreviousData,
  });

  const services = servicesQuery.data?.items ?? [];
  const checks = checksQuery.data?.items ?? [];
  const pagination = checksQuery.data?.pagination;

  const hasActiveFilters = serviceId !== 'all' || status !== 'all' || range !== 'all';
  const isRefreshing = checksQuery.isFetching && !checksQuery.isPending;

  const clearFilters = () => {
    setServiceId('all');
    setStatus('all');
    setRange('all');
    setPage(1);
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Monitoring"
        title="History"
        description="Every probe CloudPulse has recorded across your services, newest first. Filter by service, outcome or time window."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void checksQuery.refetch()}
            disabled={checksQuery.isFetching}
          >
            <RefreshCw className={cn(isRefreshing && 'animate-spin')} aria-hidden />
            Refresh
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={serviceId}
              onValueChange={(value) => {
                setServiceId(value);
                setPage(1);
                syncParams({ serviceId: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-[196px] text-[13px]"
                aria-label="Filter by service"
              >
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
              value={status}
              onValueChange={(value) => {
                const next = value as CheckStatus | 'all';
                setStatus(next);
                setPage(1);
                syncParams({ status: next });
              }}
            >
              <SelectTrigger size="sm" className="w-[132px] text-[13px]" aria-label="Filter by result">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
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
              <SelectTrigger size="sm" className="w-[148px] text-[13px]" aria-label="Filter by time range">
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
          </div>

          {hasActiveFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <X aria-hidden /> Clear filters
            </Button>
          )}
        </div>

        {checksQuery.isPending ? (
          <div className="space-y-2.5 p-4" aria-hidden>
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-11 w-full" />
            ))}
            <span className="sr-only" role="status">
              Loading check history…
            </span>
          </div>
        ) : checksQuery.isError ? (
          <ErrorState
            title="Could not load check history"
            message={getErrorMessage(
              checksQuery.error,
              'The CloudPulse API did not respond. Check that the server is running and try again.',
            )}
            onRetry={() => void checksQuery.refetch()}
            retrying={checksQuery.isFetching}
          />
        ) : checks.length === 0 ? (
          hasActiveFilters ? (
            <EmptyState
              icon={Search}
              title="No checks match these filters"
              description="Try a wider time window or clear the filters to see every recorded probe."
              action={
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Activity}
              title="No checks recorded yet"
              description="Once your services are probed by the scheduler — or you run a manual check — every result is recorded here."
            />
          )
        ) : (
          <div className={cn('transition-opacity', isRefreshing && 'opacity-70')}>
            <ChecksTable checks={checks} showService />
            {pagination && (
              <PaginationBar pagination={pagination} onPageChange={setPage} itemLabel="check" />
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
