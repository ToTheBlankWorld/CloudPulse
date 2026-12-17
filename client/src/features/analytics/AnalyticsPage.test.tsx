import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AnalyticsPage from '@/features/analytics/AnalyticsPage';
import { ApiError } from '@/services/api';
import type {
  AnalyticsOverview,
  AnalyticsServices,
  AnalyticsTrends,
  Paginated,
  Service,
} from '@/types/api';

const { overviewMock, trendsMock, servicesAnalyticsMock, listServicesMock } = vi.hoisted(() => ({
  overviewMock: vi.fn(),
  trendsMock: vi.fn(),
  servicesAnalyticsMock: vi.fn(),
  listServicesMock: vi.fn(),
}));

vi.mock('@/services/analytics', () => ({
  analyticsApi: {
    overview: overviewMock,
    trends: trendsMock,
    services: servicesAnalyticsMock,
  },
}));

vi.mock('@/services/services', () => ({
  servicesApi: {
    list: listServicesMock,
  },
}));

const now = '2026-12-17T10:00:00.000Z';

function makeOverview(overrides: Partial<AnalyticsOverview> = {}): AnalyticsOverview {
  return {
    range: '24h',
    from: now,
    to: now,
    services: {
      total: 2,
      enabled: 2,
      paused: 0,
      byStatus: { unknown: 0, operational: 1, degraded: 1, down: 0, paused: 0 },
    },
    checks: {
      total: 12,
      up: 10,
      degraded: 1,
      down: 1,
      availabilityPct: 91.67,
      avgResponseMs: 184,
    },
    incidents: { active: 1, openedInRange: 1, resolvedInRange: 1, avgResolutionSec: 420 },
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
        bucketStart: '2026-12-17T08:00:00.000Z',
        total: 0,
        up: 0,
        degraded: 0,
        down: 0,
        availabilityPct: null,
        avgResponseMs: null,
      },
      {
        bucketStart: '2026-12-17T09:00:00.000Z',
        total: 4,
        up: 3,
        degraded: 1,
        down: 0,
        availabilityPct: 100,
        avgResponseMs: 160,
      },
    ],
  };
}

function makeServicesAnalytics(): AnalyticsServices {
  return {
    range: '24h',
    from: now,
    to: now,
    items: [
      {
        serviceId: '507f1f77bcf86cd799439011',
        name: 'Alpha API',
        url: 'https://alpha.example.com/health',
        status: 'operational',
        monitoringEnabled: true,
        intervalSec: 60,
        lastCheckAt: now,
        checks: {
          total: 8,
          up: 7,
          degraded: 1,
          down: 0,
          availabilityPct: 100,
          avgResponseMs: 142,
        },
      },
      {
        serviceId: '507f1f77bcf86cd799439012',
        name: 'Beta API',
        url: 'https://beta.example.com/health',
        status: 'paused',
        monitoringEnabled: false,
        intervalSec: 300,
        lastCheckAt: null,
        checks: {
          total: 0,
          up: 0,
          degraded: 0,
          down: 0,
          availabilityPct: null,
          avgResponseMs: null,
        },
      },
    ],
  };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AnalyticsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AnalyticsPage', () => {
  beforeEach(() => {
    overviewMock.mockReset();
    trendsMock.mockReset();
    servicesAnalyticsMock.mockReset();
    listServicesMock.mockReset();
    listServicesMock.mockResolvedValue({
      items: [] as Service[],
      pagination: { page: 1, limit: 100, total: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
    } satisfies Paginated<Service>);
  });

  it('renders aggregated metrics and the per-service breakdown', async () => {
    overviewMock.mockResolvedValue(makeOverview());
    trendsMock.mockResolvedValue(makeTrends());
    servicesAnalyticsMock.mockResolvedValue(makeServicesAnalytics());
    renderPage();

    expect(await screen.findByText('91.67%')).toBeInTheDocument();
    expect(screen.getByText('184 ms')).toBeInTheDocument();
    expect(screen.getAllByText('12').length).toBeGreaterThan(0);
    expect(screen.getByText(/10 up · 1 degraded · 1 down/)).toBeInTheDocument();
    expect(screen.getByText('7m')).toBeInTheDocument();

    expect(await screen.findByText('Alpha API')).toBeInTheDocument();
    expect(screen.getByText('Beta API')).toBeInTheDocument();
    expect(screen.getByText('100.00%')).toBeInTheDocument();
    expect(screen.getByText('142 ms')).toBeInTheDocument();
    // A service with no checks reports "No checks" and em-dash rates, never fake zeros.
    expect(screen.getByText('No checks')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);

    expect(screen.getByRole('img', { name: /availability percentage per hour/i })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /check outcome counts per hour/i })).toBeInTheDocument();
  });

  it('re-queries every analytics endpoint when the range changes', async () => {
    overviewMock.mockResolvedValue(makeOverview());
    trendsMock.mockResolvedValue(makeTrends());
    servicesAnalyticsMock.mockResolvedValue(makeServicesAnalytics());
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('91.67%');
    await user.click(screen.getByRole('button', { name: '7d' }));

    await waitFor(() => {
      expect(overviewMock).toHaveBeenLastCalledWith({ range: '7d', serviceId: undefined });
      expect(trendsMock).toHaveBeenLastCalledWith({ range: '7d', serviceId: undefined });
      expect(servicesAnalyticsMock).toHaveBeenLastCalledWith({ range: '7d', serviceId: undefined });
    });
  });

  it('shows an empty state when there are no services and honest null stats', async () => {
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
    trendsMock.mockResolvedValue({
      range: '24h',
      granularity: 'hour',
      from: now,
      to: now,
      points: [],
    } satisfies AnalyticsTrends);
    servicesAnalyticsMock.mockResolvedValue({
      range: '24h',
      from: now,
      to: now,
      items: [],
    } satisfies AnalyticsServices);
    renderPage();

    expect(await screen.findByText('Nothing to analyse yet')).toBeInTheDocument();
    expect(screen.getByText('No checks recorded in this window')).toBeInTheDocument();
  });

  it('shows an error state and retries loading', async () => {
    overviewMock.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'));
    trendsMock.mockResolvedValue(makeTrends());
    servicesAnalyticsMock.mockResolvedValue(makeServicesAnalytics());
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Could not load analytics')).toBeInTheDocument();
    expect(screen.getByText('The server could not complete the request')).toBeInTheDocument();

    overviewMock.mockResolvedValueOnce(makeOverview());
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('91.67%')).toBeInTheDocument();
  });
});
