import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Activity,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { StatusBadge } from '@/components/shared/status-badge';
import { ServiceFormDialog } from '@/features/services/ServiceFormDialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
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
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
  HOSTED_SCHEDULE_NOTICE,
  formatInterval,
  formatRelativeTime,
  formatResponseTime,
} from '@/lib/format';
import { isApiError } from '@/services/api';
import { servicesApi, type ListServicesParams } from '@/services/services';
import { cn } from '@/lib/utils';
import type { Service, ServiceStatus } from '@/types/api';

type SortKey = 'createdAt' | 'name' | 'lastCheckAt';
type EnabledFilter = 'all' | 'true' | 'false';

const SORT_OPTIONS: { value: string; label: string; sort: SortKey; order: 'asc' | 'desc' }[] = [
  { value: 'newest', label: 'Newest first', sort: 'createdAt', order: 'desc' },
  { value: 'name-asc', label: 'Name A–Z', sort: 'name', order: 'asc' },
  { value: 'name-desc', label: 'Name Z–A', sort: 'name', order: 'desc' },
  { value: 'checked', label: 'Recently checked', sort: 'lastCheckAt', order: 'desc' },
];

const STATUS_FILTERS: { value: ServiceStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'operational', label: 'Operational' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'down', label: 'Down' },
  { value: 'unknown', label: 'Pending' },
  { value: 'paused', label: 'Paused' },
];

export default function ServicesPage() {
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<ServiceStatus | 'all'>('all');
  const [enabled, setEnabled] = useState<EnabledFilter>('all');
  const [sortValue, setSortValue] = useState('newest');

  const [formOpen, setFormOpen] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Service | null>(null);

  // Debounce the search box so typing does not fire a request per keystroke.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  const sortOption = SORT_OPTIONS.find((option) => option.value === sortValue) ?? SORT_OPTIONS[0]!;

  const params: ListServicesParams = useMemo(
    () => ({
      page,
      limit: 10,
      search: search || undefined,
      status,
      enabled,
      sort: sortOption.sort,
      order: sortOption.order,
    }),
    [page, search, status, enabled, sortOption.sort, sortOption.order],
  );

  const servicesQuery = useQuery({
    queryKey: ['services', params],
    queryFn: () => servicesApi.list(params),
    placeholderData: keepPreviousData,
  });

  const invalidateServiceData = () => {
    void queryClient.invalidateQueries({ queryKey: ['services'] });
    void queryClient.invalidateQueries({ queryKey: ['analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['overview'] });
  };

  const toggleMutation = useMutation({
    mutationFn: (service: Service) =>
      servicesApi.update(service.id, { monitoringEnabled: !service.monitoringEnabled }),
    onSuccess: (updated) => {
      invalidateServiceData();
      void queryClient.invalidateQueries({ queryKey: ['service', updated.id] });
      toast.success(updated.monitoringEnabled ? 'Monitoring resumed' : 'Monitoring paused', {
        description: updated.monitoringEnabled
          ? `${updated.name} is queued for a check.`
          : `${updated.name} keeps its history but will not be checked.`,
      });
    },
    onError: (error) => {
      toast.error('Could not update monitoring', {
        description: isApiError(error) ? error.message : 'Check your connection and try again.',
      });
    },
  });

  const checkMutation = useMutation({
    mutationFn: (service: Service) => servicesApi.checkNow(service.id),
    onSuccess: (result) => {
      invalidateServiceData();
      void queryClient.invalidateQueries({ queryKey: ['service', result.service.id] });
      void queryClient.invalidateQueries({ queryKey: ['checks'] });
      void queryClient.invalidateQueries({ queryKey: ['incidents'] });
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
      toast.error('Could not run a check', {
        description: isApiError(error) ? error.message : 'Check your connection and try again.',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (service: Service) => servicesApi.remove(service.id),
    onSuccess: (_data, service) => {
      setDeleteTarget(null);
      invalidateServiceData();
      toast.success('Service deleted', { description: `${service.name} was removed.` });
    },
    onError: (error) => {
      toast.error('Could not delete service', {
        description: isApiError(error) ? error.message : 'Check your connection and try again.',
      });
    },
  });

  const openCreate = () => {
    setEditingService(null);
    setFormOpen(true);
  };

  const openEdit = (service: Service) => {
    setEditingService(service);
    setFormOpen(true);
  };

  const hasActiveFilters = Boolean(searchInput.trim()) || status !== 'all' || enabled !== 'all';
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setStatus('all');
    setEnabled('all');
    setPage(1);
  };

  const data = servicesQuery.data;
  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const isInitialLoading = servicesQuery.isPending;
  const isRefreshing = servicesQuery.isFetching && !servicesQuery.isPending;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Monitoring"
        title="Services"
        description="Endpoints CloudPulse probes on a schedule. Each check records availability, status code and response time."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void servicesQuery.refetch()}
              disabled={servicesQuery.isFetching}
            >
              <RefreshCw className={cn(isRefreshing && 'animate-spin')} aria-hidden />
              Refresh
            </Button>
            <Button size="sm" onClick={openCreate}>
              <Plus aria-hidden /> Add service
            </Button>
          </>
        }
      />

      <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        {HOSTED_SCHEDULE_NOTICE}
      </p>

      <Card className="overflow-hidden">
        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative w-full lg:max-w-xs">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <label htmlFor="services-search" className="sr-only">
              Search services
            </label>
            <Input
              id="services-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search by name or URL…"
              className="h-8 pl-8 pr-8 text-[13px]"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={status}
              onValueChange={(value) => {
                setStatus(value as ServiceStatus | 'all');
                setPage(1);
              }}
            >
              <SelectTrigger size="sm" className="w-[142px] text-[13px]" aria-label="Filter by status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTERS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={enabled}
              onValueChange={(value) => {
                setEnabled(value as EnabledFilter);
                setPage(1);
              }}
            >
              <SelectTrigger size="sm" className="w-[136px] text-[13px]" aria-label="Filter by monitoring state">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any monitoring</SelectItem>
                <SelectItem value="true">Enabled only</SelectItem>
                <SelectItem value="false">Paused only</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={sortValue}
              onValueChange={(value) => {
                setSortValue(value);
                setPage(1);
              }}
            >
              <SelectTrigger size="sm" className="w-[156px] text-[13px]" aria-label="Sort services">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Content */}
        {isInitialLoading ? (
          <div className="p-4">
            <div className="space-y-2.5" aria-hidden>
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="flex items-center gap-4 rounded-lg border border-border/70 px-4 py-3.5">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-36" />
                    <Skeleton className="h-3 w-56" />
                  </div>
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="hidden h-3 w-16 sm:block" />
                  <Skeleton className="hidden h-3 w-20 md:block" />
                </div>
              ))}
            </div>
            <span className="sr-only" role="status">
              Loading services…
            </span>
          </div>
        ) : servicesQuery.isError ? (
          <ErrorState
            title="Could not load services"
            message={
              isApiError(servicesQuery.error)
                ? servicesQuery.error.message
                : 'The CloudPulse API did not respond. Check that the server is running and try again.'
            }
            onRetry={() => void servicesQuery.refetch()}
            retrying={servicesQuery.isFetching}
          />
        ) : items.length === 0 ? (
          hasActiveFilters ? (
            <EmptyState
              icon={Search}
              title="No services match these filters"
              description="Try a different search term or clear the filters to see every monitored service."
              action={
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Server}
              title="No services monitored yet"
              description="Add your first HTTP or HTTPS endpoint. CloudPulse will check it on your chosen interval and record every result."
              action={
                <Button size="sm" onClick={openCreate}>
                  <Plus aria-hidden /> Add your first service
                </Button>
              }
            />
          )
        ) : (
          <>
            <div className={cn('transition-opacity', isRefreshing && 'opacity-70')}>
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Service</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden sm:table-cell">Response</TableHead>
                    <TableHead className="hidden md:table-cell">Schedule</TableHead>
                    <TableHead className="hidden lg:table-cell">Last check</TableHead>
                    <TableHead className="w-12 text-right">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((service) => (
                    <TableRow key={service.id}>
                      <TableCell className="max-w-[260px] sm:max-w-[320px]">
                        <div className="flex items-start gap-3">
                          <span
                            aria-hidden
                            className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted/50 text-muted-foreground"
                          >
                            <Server className="size-3.5" />
                          </span>
                          <div className="min-w-0">
                            <Link
                              to={`/services/${service.id}`}
                              className="block truncate rounded text-[13px] font-medium text-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                            >
                              {service.name}
                            </Link>
                            <p
                              className="truncate font-mono text-[11px] text-muted-foreground"
                              title={service.url}
                            >
                              {service.url.replace(/^https?:\/\//, '')}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={service.status} />
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <span className="font-numeric text-[13px] text-foreground">
                          {formatResponseTime(service.lastResponseTimeMs)}
                        </span>
                        {service.lastStatusCode !== null && (
                          <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                            HTTP {service.lastStatusCode}
                          </span>
                        )}
                        {service.lastError && !service.lastStatusCode && (
                          <span
                            className="block max-w-[180px] truncate text-[11px] text-status-down"
                            title={service.lastError}
                          >
                            {service.lastError}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <span className="text-[13px] text-muted-foreground">
                          {service.monitoringEnabled ? formatInterval(service.intervalSec) : 'Paused'}
                        </span>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        <span
                          className="text-[13px] text-muted-foreground"
                          title={service.lastCheckAt ?? undefined}
                        >
                          {formatRelativeTime(service.lastCheckAt)}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Actions for ${service.name}`}
                            >
                              <Ellipsis />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => openEdit(service)}>
                              <Pencil aria-hidden /> Edit service
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={
                                !service.monitoringEnabled ||
                                (checkMutation.isPending && checkMutation.variables?.id === service.id)
                              }
                              onSelect={() => checkMutation.mutate(service)}
                            >
                              <Activity aria-hidden />{' '}
                              {checkMutation.isPending && checkMutation.variables?.id === service.id
                                ? 'Checking…'
                                : 'Check now'}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={toggleMutation.isPending}
                              onSelect={() => toggleMutation.mutate(service)}
                            >
                              {service.monitoringEnabled ? (
                                <>
                                  <Pause aria-hidden /> Pause monitoring
                                </>
                              ) : (
                                <>
                                  <Play aria-hidden /> Resume monitoring
                                </>
                              )}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(service)}>
                              <Trash2 aria-hidden /> Delete service
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {pagination && (
              <div className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">
                  Showing{' '}
                  <span className="font-numeric text-foreground">
                    {(pagination.page - 1) * pagination.limit + 1}–
                    {Math.min(pagination.page * pagination.limit, pagination.total)}
                  </span>{' '}
                  of <span className="font-numeric text-foreground">{pagination.total}</span>{' '}
                  {pagination.total === 1 ? 'service' : 'services'}
                </p>
                {pagination.totalPages > 1 && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                      disabled={!pagination.hasPreviousPage}
                    >
                      <ChevronLeft aria-hidden /> Previous
                    </Button>
                    <span className="font-numeric px-1 text-xs text-muted-foreground">
                      Page {pagination.page} of {pagination.totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage((current) => current + 1)}
                      disabled={!pagination.hasNextPage}
                    >
                      Next <ChevronRight aria-hidden />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </Card>

      <ServiceFormDialog
        key={`${formOpen ? 'open' : 'closed'}-${editingService?.id ?? 'new'}`}
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditingService(null);
        }}
        service={editingService}
      />

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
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
                if (deleteTarget) deleteMutation.mutate(deleteTarget);
              }}
            >
              {deleteMutation.isPending ? 'Deleting…' : 'Delete service'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
