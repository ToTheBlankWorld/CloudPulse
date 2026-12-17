import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MonitoringHistoryPage from '@/features/history/MonitoringHistoryPage';
import { ApiError } from '@/services/api';
import type { CheckResult, Paginated, Service } from '@/types/api';

const { listChecksMock, listServicesMock } = vi.hoisted(() => ({
  listChecksMock: vi.fn(),
  listServicesMock: vi.fn(),
}));

vi.mock('@/services/monitoring', () => ({
  monitoringApi: { listChecks: listChecksMock, listServiceChecks: vi.fn() },
}));

vi.mock('@/services/services', () => ({
  servicesApi: { list: listServicesMock },
}));

const SERVICE_ID = '507f1f77bcf86cd799439011';
const now = new Date().toISOString();

const services: Service[] = [
  {
    id: SERVICE_ID,
    name: 'Public API',
    url: 'https://api.example.com/health',
    hostname: 'api.example.com',
    intervalSec: 60,
    timeoutMs: 5000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
    status: 'operational',
    lastCheckAt: now,
    lastStatusCode: 200,
    lastResponseTimeMs: 120,
    lastError: null,
    lastErrorType: null,
    consecutiveFailures: 0,
    consecutiveSuccesses: 5,
    lastStatusChangeAt: now,
    nextCheckAt: now,
    activeIncidentId: null,
    createdAt: now,
    updatedAt: now,
  },
];

function makeCheck(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    id: '507f1f77bcf86cd799439031',
    serviceId: SERVICE_ID,
    serviceName: 'Public API',
    timestamp: now,
    status: 'up',
    statusCode: 200,
    responseTimeMs: 120,
    error: null,
    errorType: null,
    trigger: 'scheduled',
    ...overrides,
  };
}

function makePage(items: CheckResult[], page = 1, total = items.length): Paginated<CheckResult> {
  const totalPages = Math.max(1, Math.ceil(total / 20));
  return {
    items,
    pagination: {
      page,
      limit: 20,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1,
    },
  };
}

function renderPage(initialEntry = '/history') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <MonitoringHistoryPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('MonitoringHistoryPage', () => {
  beforeEach(() => {
    listChecksMock.mockReset();
    listServicesMock.mockReset();
    listServicesMock.mockResolvedValue({
      items: services,
      pagination: { page: 1, limit: 100, total: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
    });
  });

  it('reads initial filters from the URL and renders checks with service links', async () => {
    listChecksMock.mockResolvedValue(
      makePage([
        makeCheck(),
        makeCheck({
          id: '507f1f77bcf86cd799439032',
          status: 'down',
          statusCode: 503,
          error: 'HTTP 503 Service Unavailable',
          errorType: 'http_status',
          trigger: 'manual',
          responseTimeMs: 340,
        }),
      ]),
    );
    renderPage(`/history?serviceId=${SERVICE_ID}&status=down&range=24h`);

    await waitFor(() =>
      expect(listChecksMock).toHaveBeenCalledWith({
        page: 1,
        limit: 20,
        serviceId: SERVICE_ID,
        status: 'down',
        range: '24h',
      }),
    );
    const serviceLinks = await screen.findAllByRole('link', { name: 'Public API' });
    expect(serviceLinks).toHaveLength(2);
    for (const link of serviceLinks) {
      expect(link).toHaveAttribute('href', `/services/${SERVICE_ID}`);
    }
    expect(screen.getByText('HTTP 503 Service Unavailable')).toBeInTheDocument();
    expect(screen.getAllByText('HTTP 200').length).toBeGreaterThan(0);
    expect(screen.getByText('manual')).toBeInTheDocument();
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 1–2 of 2 checks');
    expect(listServicesMock).toHaveBeenCalledWith({ limit: 100, sort: 'name', order: 'asc' });
  });

  it('shows a first-run empty state without filters and a filtered empty state with clear action', async () => {
    listChecksMock.mockResolvedValueOnce(makePage([]));
    const user = userEvent.setup();
    const { unmount } = renderPage();

    expect(await screen.findByText('No checks recorded yet')).toBeInTheDocument();
    unmount();

    listChecksMock.mockResolvedValueOnce(makePage([]));
    renderPage('/history?status=down');
    expect(await screen.findByText('No checks match these filters')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0] as HTMLElement);
    await waitFor(() =>
      expect(listChecksMock).toHaveBeenLastCalledWith({
        page: 1,
        limit: 20,
        serviceId: undefined,
        status: undefined,
        range: undefined,
      }),
    );
  });

  it('paginates through check history and disables previous on the first page', async () => {
    listChecksMock
      .mockResolvedValueOnce(makePage([makeCheck()], 1, 25))
      .mockResolvedValueOnce(makePage([makeCheck({ id: '507f1f77bcf86cd799439033' })], 2, 25));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/Showing/)).toHaveTextContent('Showing 1–20 of 25 checks');
    expect(screen.getByRole('button', { name: /previous/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /next/i }));

    await waitFor(() =>
      expect(listChecksMock).toHaveBeenLastCalledWith({
        page: 2,
        limit: 20,
        serviceId: undefined,
        status: undefined,
        range: undefined,
      }),
    );
    await waitFor(() =>
      expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 21–25 of 25 checks'),
    );
  });

  it('shows an error state and retries the query', async () => {
    listChecksMock
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'))
      .mockResolvedValueOnce(makePage([makeCheck()]));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Could not load check history')).toBeInTheDocument();
    expect(screen.getByText('The server could not complete the request')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect((await screen.findAllByRole('link', { name: 'Public API' })).length).toBeGreaterThan(0);
  });
});
