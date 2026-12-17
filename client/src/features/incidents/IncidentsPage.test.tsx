import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import IncidentsPage from '@/features/incidents/IncidentsPage';
import { ApiError } from '@/services/api';
import type { Incident, Paginated, Service } from '@/types/api';

const { listMock, acknowledgeMock, resolveMock, listServicesMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  acknowledgeMock: vi.fn(),
  resolveMock: vi.fn(),
  listServicesMock: vi.fn(),
}));

vi.mock('@/services/incidents', () => ({
  incidentsApi: {
    list: listMock,
    acknowledge: acknowledgeMock,
    resolve: resolveMock,
    get: vi.fn(),
  },
}));

vi.mock('@/services/services', () => ({
  servicesApi: {
    list: listServicesMock,
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const started = new Date(Date.now() - 30 * 60 * 1000).toISOString();

function makeIncident(overrides: Partial<Incident> = {}): Incident {
  return {
    id: '507f1f77bcf86cd799439021',
    serviceId: '507f1f77bcf86cd799439011',
    serviceName: 'Public API',
    status: 'open',
    active: true,
    startedAt: started,
    acknowledgedAt: null,
    resolvedAt: null,
    durationSec: null,
    failureReason: 'HTTP 503 Service Unavailable',
    errorType: 'http_status',
    lastError: 'HTTP 503 Service Unavailable',
    lastFailedAt: started,
    failureCount: 3,
    createdAt: started,
    updatedAt: started,
    ...overrides,
  };
}

function makePage(items: Incident[]): Paginated<Incident> {
  return {
    items,
    pagination: {
      page: 1,
      limit: 15,
      total: items.length,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
  };
}

const services: Service[] = [];

function renderPage(initialEntry = '/incidents') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <IncidentsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('IncidentsPage', () => {
  beforeEach(() => {
    listMock.mockReset();
    acknowledgeMock.mockReset();
    resolveMock.mockReset();
    listServicesMock.mockReset();
    listServicesMock.mockResolvedValue({
      items: services,
      pagination: { page: 1, limit: 100, total: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
    });
  });

  it('renders incidents with status, failure details and lifecycle actions', async () => {
    listMock.mockResolvedValue(
      makePage([
        makeIncident(),
        makeIncident({
          id: '507f1f77bcf86cd799439022',
          status: 'resolved',
          active: false,
          resolvedAt: new Date().toISOString(),
          durationSec: 1800,
          failureCount: 1,
          failureReason: 'Request timed out after 5000 ms',
          lastError: 'Request timed out after 5000 ms',
          errorType: 'timeout',
        }),
      ]),
    );
    renderPage();

    expect(await screen.findAllByText('Public API')).toHaveLength(2);
    expect(screen.getAllByText('Open').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Resolved').length).toBeGreaterThan(0);
    expect(screen.getAllByText('HTTP 503 Service Unavailable').length).toBeGreaterThan(0);
    expect(screen.getByText('Request timed out after 5000 ms')).toBeInTheDocument();
    expect(screen.getByText(/3 failed checks/)).toBeInTheDocument();
    expect(screen.getByText(/lasted 30m/)).toBeInTheDocument();

    // Only the active incident offers acknowledge/resolve (exact names skip the status tab).
    expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^resolve$/i })).toHaveLength(1);
  });

  it('acknowledges an active incident through the API', async () => {
    const incident = makeIncident();
    listMock.mockResolvedValue(makePage([incident]));
    acknowledgeMock.mockResolvedValue({
      ...incident,
      status: 'acknowledged',
      acknowledgedAt: new Date().toISOString(),
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Public API');
    await user.click(screen.getByRole('button', { name: 'Acknowledge' }));

    await waitFor(() => expect(acknowledgeMock).toHaveBeenCalledWith(incident.id));
    expect(await screen.findByRole('button', { name: /^resolve$/i })).toBeInTheDocument();
  });

  it('resolves an incident only after confirmation', async () => {
    const incident = makeIncident();
    listMock.mockResolvedValue(makePage([incident]));
    resolveMock.mockResolvedValue({
      ...incident,
      status: 'resolved',
      active: false,
      resolvedAt: new Date().toISOString(),
      durationSec: 1800,
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Public API');
    await user.click(screen.getByRole('button', { name: /^resolve$/i }));

    const confirm = await screen.findByRole('alertdialog');
    expect(resolveMock).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: /resolve incident/i }));

    await waitFor(() => expect(resolveMock).toHaveBeenCalledWith(incident.id));
  });

  it('opens the detail dialog with the incident timeline', async () => {
    listMock.mockResolvedValue(makePage([makeIncident()]));
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Public API');
    await user.click(screen.getByRole('button', { name: /details/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Failure')).toBeInTheDocument();
    expect(within(dialog).getByText('Last failed check')).toBeInTheDocument();
    expect(within(dialog).getByText('Not acknowledged')).toBeInTheDocument();
    expect(within(dialog).getByText('Still active')).toBeInTheDocument();
    expect(within(dialog).getByText('http_status')).toBeInTheDocument();
  });

  it('shows a filter-aware empty state and surfaces load errors with retry', async () => {
    listMock.mockResolvedValueOnce(makePage([]));
    renderPage();

    expect(await screen.findByText('No incidents recorded')).toBeInTheDocument();

    listMock.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'));
    listMock.mockResolvedValueOnce(makePage([makeIncident()]));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /refresh/i }));

    expect(await screen.findByText('Could not load incidents')).toBeInTheDocument();
    expect(screen.getByText('The server could not complete the request')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect((await screen.findAllByText('Public API')).length).toBeGreaterThan(0);
  });

  it('requests a status filter from the tabs', async () => {
    listMock.mockResolvedValue(makePage([makeIncident()]));
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Public API');
    await user.click(screen.getByRole('button', { name: 'Resolved' }));

    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'resolved', page: 1 })),
    );
  });
});
