import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import OverviewPage from '@/features/overview/OverviewPage';
import type {
  AnalyticsOverview,
  AnalyticsTrends,
  CheckResult,
  Incident,
  Paginated,
  Service,
} from '@/types/api';

const { overviewMock, trendsMock, incidentsListMock, listChecksMock, listServicesMock } = vi.hoisted(
  () => ({
    overviewMock: vi.fn(),
    trendsMock: vi.fn(),
    incidentsListMock: vi.fn(),
    listChecksMock: vi.fn(),
    listServicesMock: vi.fn(),
  }),
);

vi.mock('@/services/analytics', () => ({
  analyticsApi: { overview: overviewMock, trends: trendsMock, services: vi.fn() },
}));
vi.mock('@/services/incidents', () => ({
  incidentsApi: { list: incidentsListMock },
}));
vi.mock('@/services/monitoring', () => ({
  monitoringApi: { listChecks: listChecksMock },
}));
vi.mock('@/services/services', () => ({
  servicesApi: { list: listServicesMock },
}));

const now = new Date().toISOString();

function emptyPage<T>(): Paginated<T> {
  return {
    items: [],
    pagination: { page: 1, limit: 10, total: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
  };
}

function makeOverview(overrides: Partial<AnalyticsOverview> = {}): AnalyticsOverview {
  return {
    range: '24h',
    from: now,
    to: now,
    services: {
      total: 3,
      enabled: 2,
      paused: 1,
      byStatus: { unknown: 0, operational: 1, degraded: 1, down: 1, paused: 0 },
    },
    checks: { total: 20, up: 17, degraded: 1, down: 2, availabilityPct: 90, avgResponseMs: 210 },
    incidents: { active: 1, openedInRange: 2, resolvedInRange: 1, avgResolutionSec: 300 },
    ...overrides,
  };
}

function makeTrends(): AnalyticsTrends {
  return {
    range: '24h',
    granularity: 'hour',
    from: now,
    to: now,
    points: [
      {
        bucketStart: now,
        total: 4,
        up: 4,
        degraded: 0,
        down: 0,
        availabilityPct: 100,
        avgResponseMs: 120,
      },
    ],
  };
}

const incident: Incident = {
  id: '507f1f77bcf86cd799439021',
  serviceId: '507f1f77bcf86cd799439011',
  serviceName: 'Billing API',
  status: 'open',
  active: true,
  startedAt: now,
  acknowledgedAt: null,
  resolvedAt: null,
  durationSec: null,
  failureReason: 'HTTP 503 Service Unavailable',
  errorType: 'http_status',
  lastError: 'HTTP 503 Service Unavailable',
  lastFailedAt: now,
  failureCount: 2,
  createdAt: now,
  updatedAt: now,
};

const check: CheckResult = {
  id: '507f1f77bcf86cd799439031',
  serviceId: '507f1f77bcf86cd799439011',
  serviceName: 'Billing API',
  timestamp: now,
  status: 'down',
  statusCode: null,
  responseTimeMs: 5000,
  error: 'Request timed out after 5000 ms',
  errorType: 'timeout',
  trigger: 'scheduled',
};

const service: Service = {
  id: '507f1f77bcf86cd799439011',
  name: 'Billing API',
  url: 'https://billing.example.com/health',
  hostname: 'billing.example.com',
  intervalSec: 60,
  timeoutMs: 10000,
  slowThresholdMs: 2000,
  monitoringEnabled: true,
  status: 'down',
  lastCheckAt: now,
  lastStatusCode: null,
  lastResponseTimeMs: 5000,
  lastError: 'Request timed out after 5000 ms',
  lastErrorType: 'timeout',
  consecutiveFailures: 2,
  consecutiveSuccesses: 0,
  lastStatusChangeAt: now,
  nextCheckAt: now,
  activeIncidentId: incident.id,
  createdAt: now,
  updatedAt: now,
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OverviewPage', () => {
  beforeEach(() => {
    overviewMock.mockReset();
    trendsMock.mockReset();
    incidentsListMock.mockReset();
    listChecksMock.mockReset();
    listServicesMock.mockReset();

    overviewMock.mockResolvedValue(makeOverview());
    trendsMock.mockResolvedValue(makeTrends());
    incidentsListMock.mockResolvedValue({ ...emptyPage<Incident>(), items: [incident] });
    listChecksMock.mockResolvedValue({ ...emptyPage<CheckResult>(), items: [check] });
    listServicesMock.mockResolvedValue({ ...emptyPage<Service>(), items: [service] });
  });

  it('shows real aggregated health, active incidents, recent checks and services needing attention', async () => {
    renderPage();

    expect(await screen.findByText('90.00%')).toBeInTheDocument();
    expect(screen.getByText('210 ms')).toBeInTheDocument();
    expect(screen.getByText(/20 checks · 2 down · 1 degraded/)).toBeInTheDocument();
    expect(screen.getByText(/2 opened · 1 resolved in range/)).toBeInTheDocument();
    expect(screen.getByText(/2 enabled · 1 paused/)).toBeInTheDocument();

    // Service health distribution and attention callout link to the detail page.
    const serviceLinks = screen
      .getAllByRole('link', { name: 'Billing API' })
      .filter((link) => link.getAttribute('href')?.startsWith('/services/'));
    expect(serviceLinks.length).toBeGreaterThan(0);
    for (const link of serviceLinks) {
      expect(link).toHaveAttribute('href', '/services/507f1f77bcf86cd799439011');
    }
    expect(screen.getAllByText('HTTP 503 Service Unavailable').length).toBeGreaterThan(0);
    expect(screen.getByText('Recent checks')).toBeInTheDocument();
    // Response time of the failed check is still displayed from the real record.
    expect(screen.getByText(/5.00 s/)).toBeInTheDocument();
  });

  it('shows a first-run empty state when no services exist', async () => {
    overviewMock.mockResolvedValue(
      makeOverview({
        services: {
          total: 0,
          enabled: 0,
          paused: 0,
          byStatus: { unknown: 0, operational: 0, degraded: 0, down: 0, paused: 0 },
        },
        checks: { total: 0, up: 0, degraded: 0, down: 0, availabilityPct: null, avgResponseMs: null },
        incidents: { active: 0, openedInRange: 0, resolvedInRange: 0, avgResolutionSec: null },
      }),
    );
    incidentsListMock.mockResolvedValue(emptyPage<Incident>());
    listChecksMock.mockResolvedValue(emptyPage<CheckResult>());
    listServicesMock.mockResolvedValue(emptyPage<Service>());

    renderPage();

    expect(await screen.findByText('No services monitored yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /add your first service/i })).toHaveAttribute('href', '/services');
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('reloads overview and trends when the range changes', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('90.00%');
    await user.click(screen.getByRole('button', { name: '7d' }));

    await waitFor(() => {
      expect(overviewMock).toHaveBeenLastCalledWith({ range: '7d' });
      expect(trendsMock).toHaveBeenLastCalledWith({ range: '7d' });
    });
  });
});
