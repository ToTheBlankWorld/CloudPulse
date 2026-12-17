import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ServiceDetailPage from '@/features/services/ServiceDetailPage';
import { ApiError } from '@/services/api';
import type {
  AnalyticsOverview,
  AnalyticsTrends,
  CheckResult,
  Incident,
  Paginated,
  Service,
} from '@/types/api';

const {
  getServiceMock,
  updateServiceMock,
  removeServiceMock,
  checkNowMock,
  overviewMock,
  trendsMock,
  listServiceChecksMock,
  listIncidentsMock,
  toastMock,
} = vi.hoisted(() => ({
  getServiceMock: vi.fn(),
  updateServiceMock: vi.fn(),
  removeServiceMock: vi.fn(),
  checkNowMock: vi.fn(),
  overviewMock: vi.fn(),
  trendsMock: vi.fn(),
  listServiceChecksMock: vi.fn(),
  listIncidentsMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/services/services', () => ({
  servicesApi: {
    get: getServiceMock,
    update: updateServiceMock,
    remove: removeServiceMock,
    checkNow: checkNowMock,
    list: vi.fn(),
    create: vi.fn(),
  },
}));
vi.mock('@/services/analytics', () => ({
  analyticsApi: { overview: overviewMock, trends: trendsMock, services: vi.fn() },
}));
vi.mock('@/services/monitoring', () => ({
  monitoringApi: { listServiceChecks: listServiceChecksMock, listChecks: vi.fn() },
}));
vi.mock('@/services/incidents', () => ({
  incidentsApi: { list: listIncidentsMock, acknowledge: vi.fn(), resolve: vi.fn(), get: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: toastMock }));

const SERVICE_ID = '507f1f77bcf86cd799439011';
const now = new Date().toISOString();

function emptyPage<T>(limit = 10): Paginated<T> {
  return {
    items: [],
    pagination: { page: 1, limit, total: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
  };
}

function makeService(overrides: Partial<Service> = {}): Service {
  return {
    id: SERVICE_ID,
    name: 'Public API',
    url: 'https://api.example.com/health',
    hostname: 'api.example.com',
    intervalSec: 60,
    timeoutMs: 10000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
    status: 'operational',
    lastCheckAt: now,
    lastStatusCode: 200,
    lastResponseTimeMs: 184,
    lastError: null,
    lastErrorType: null,
    consecutiveFailures: 0,
    consecutiveSuccesses: 5,
    lastStatusChangeAt: now,
    nextCheckAt: now,
    activeIncidentId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const check: CheckResult = {
  id: '507f1f77bcf86cd799439031',
  serviceId: SERVICE_ID,
  serviceName: 'Public API',
  timestamp: now,
  status: 'up',
  statusCode: 200,
  responseTimeMs: 184,
  error: null,
  errorType: null,
  trigger: 'scheduled',
};

function makeOverview(): AnalyticsOverview {
  return {
    range: '24h',
    from: now,
    to: now,
    services: {
      total: 1,
      enabled: 1,
      paused: 0,
      byStatus: { unknown: 0, operational: 1, degraded: 0, down: 0, paused: 0 },
    },
    checks: { total: 12, up: 11, degraded: 1, down: 0, availabilityPct: 100, avgResponseMs: 150 },
    incidents: { active: 0, openedInRange: 1, resolvedInRange: 1, avgResolutionSec: 300 },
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
        total: 12,
        up: 11,
        degraded: 1,
        down: 0,
        availabilityPct: 100,
        avgResponseMs: 150,
      },
    ],
  };
}

function renderPage(id = SERVICE_ID) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/services/${id}`]}>
        <Routes>
          <Route path="/services" element={<div>Services list</div>} />
          <Route path="/services/:id" element={<ServiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ServiceDetailPage', () => {
  beforeEach(() => {
    getServiceMock.mockReset();
    updateServiceMock.mockReset();
    removeServiceMock.mockReset();
    checkNowMock.mockReset();
    overviewMock.mockReset();
    trendsMock.mockReset();
    listServiceChecksMock.mockReset();
    listIncidentsMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.warning.mockReset();

    getServiceMock.mockResolvedValue(makeService());
    overviewMock.mockResolvedValue(makeOverview());
    trendsMock.mockResolvedValue(makeTrends());
    listServiceChecksMock.mockResolvedValue({ ...emptyPage<CheckResult>(), items: [check] });
    listIncidentsMock.mockResolvedValue(emptyPage<Incident>(5));
  });

  it('renders service configuration, scoped analytics, check history and incidents', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Public API' })).toBeInTheDocument();
    expect(screen.getByText('https://api.example.com/health')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open endpoint/i })).toHaveAttribute(
      'href',
      'https://api.example.com/health',
    );

    expect(await screen.findByText('100.00%')).toBeInTheDocument();
    expect(screen.getByText(/12 checks in this window/)).toBeInTheDocument();
    expect(screen.getAllByText('150 ms').length).toBeGreaterThan(0);
    expect(screen.getByText(/11 up · 1 degraded · 0 down/)).toBeInTheDocument();
    expect(screen.getByText(/1 opened · 1 resolved in 24h/)).toBeInTheDocument();

    // Configuration card.
    expect(screen.getByText('Every 1m')).toBeInTheDocument();
    expect(screen.getByText('10 s')).toBeInTheDocument();
    expect(screen.getByText('2.00 s')).toBeInTheDocument();

    // Scoped requests.
    expect(overviewMock).toHaveBeenCalledWith({ range: '24h', serviceId: SERVICE_ID });
    expect(trendsMock).toHaveBeenCalledWith({ range: '24h', serviceId: SERVICE_ID });
    expect(listServiceChecksMock).toHaveBeenCalledWith(SERVICE_ID, {
      page: 1,
      limit: 10,
      status: undefined,
    });
    expect(listIncidentsMock).toHaveBeenCalledWith({ serviceId: SERVICE_ID, limit: 5 });

    // Check history row and empty incidents section.
    expect(await screen.findByText('HTTP 200')).toBeInTheDocument();
    expect(screen.getByText('No incidents recorded')).toBeInTheDocument();
  });

  it('runs a manual check and reports its real outcome', async () => {
    const updated = makeService({ status: 'down', lastStatusCode: null, lastError: 'HTTP 503 Service Unavailable' });
    checkNowMock.mockResolvedValue({
      service: updated,
      check: {
        ...check,
        status: 'down',
        statusCode: 503,
        responseTimeMs: 42,
        error: 'HTTP 503 Service Unavailable',
        errorType: 'http_status',
        trigger: 'manual',
      },
      incidentOpened: null,
      incidentResolved: null,
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('heading', { name: 'Public API' });
    await user.click(screen.getByRole('button', { name: /check now/i }));

    await waitFor(() => expect(checkNowMock).toHaveBeenCalledWith(SERVICE_ID));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        'Public API is down',
        expect.objectContaining({ description: 'HTTP 503 Service Unavailable' }),
      ),
    );
  });

  it('disables manual checks while monitoring is paused', async () => {
    getServiceMock.mockResolvedValue(makeService({ monitoringEnabled: false, status: 'paused' }));
    renderPage();

    await screen.findByRole('heading', { name: 'Public API' });
    expect(screen.getByRole('button', { name: /check now/i })).toBeDisabled();
    expect(screen.getByText(/Monitoring is paused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^resume$/i })).toBeInTheDocument();
  });

  it('shows a not-found state for unknown or unauthorized service ids', async () => {
    getServiceMock.mockRejectedValue(new ApiError(404, 'SERVICE_NOT_FOUND', 'Service not found'));
    renderPage();

    expect(await screen.findByText('Service not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to services/i })).toHaveAttribute('href', '/services');
    expect(overviewMock).not.toHaveBeenCalled();
  });

  it('does not query for malformed ids', async () => {
    renderPage('not-an-object-id');

    expect(await screen.findByText('Service not found')).toBeInTheDocument();
    expect(getServiceMock).not.toHaveBeenCalled();
  });
});
