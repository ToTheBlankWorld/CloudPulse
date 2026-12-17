import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ServicesPage from '@/features/services/ServicesPage';
import { ApiError } from '@/services/api';
import type { Paginated, Service } from '@/types/api';

const { listMock, createMock, updateMock, removeMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  createMock: vi.fn(),
  updateMock: vi.fn(),
  removeMock: vi.fn(),
}));

vi.mock('@/services/services', () => ({
  servicesApi: {
    list: listMock,
    create: createMock,
    update: updateMock,
    remove: removeMock,
    get: vi.fn(),
    checkNow: vi.fn(),
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const now = '2026-12-17T10:00:00.000Z';

function makeService(overrides: Partial<Service> = {}): Service {
  return {
    id: '507f1f77bcf86cd799439011',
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

function makePage(items: Service[]): Paginated<Service> {
  return {
    items,
    pagination: {
      page: 1,
      limit: 10,
      total: items.length,
      totalPages: Math.max(1, Math.ceil(items.length / 10)),
      hasNextPage: false,
      hasPreviousPage: false,
    },
  };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ServicesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ServicesPage', () => {
  beforeEach(() => {
    listMock.mockReset();
    createMock.mockReset();
    updateMock.mockReset();
    removeMock.mockReset();
  });

  it('renders services returned by the API with status, response time and schedule', async () => {
    listMock.mockResolvedValue(
      makePage([
        makeService(),
        makeService({
          id: '507f1f77bcf86cd799439012',
          name: 'Billing Worker',
          url: 'https://billing.example.com/ping',
          status: 'down',
          lastStatusCode: null,
          lastResponseTimeMs: null,
          lastError: 'Request timed out after 5000 ms',
          monitoringEnabled: false,
        }),
      ]),
    );
    renderPage();

    expect(await screen.findByText('Public API')).toBeInTheDocument();
    expect(screen.getByText('api.example.com/health')).toBeInTheDocument();
    expect(screen.getByText('Operational')).toBeInTheDocument();
    expect(screen.getByText('184 ms')).toBeInTheDocument();
    expect(screen.getByText('HTTP 200')).toBeInTheDocument();
    expect(screen.getByText('Every 1m')).toBeInTheDocument();

    expect(screen.getByText('Billing Worker')).toBeInTheDocument();
    expect(screen.getByText('Down')).toBeInTheDocument();
    expect(screen.getByText('Request timed out after 5000 ms')).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 1–2 of 2 services');
  });

  it('shows an empty state and creates a service through the dialog', async () => {
    listMock.mockResolvedValue(makePage([]));
    createMock.mockResolvedValue(
      makeService({ id: '507f1f77bcf86cd799439099', name: 'Docs Site', url: 'https://docs.example.com/' }),
    );
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('No services monitored yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add your first service' }));
    const dialog = await screen.findByRole('dialog');

    // Client-side validation prevents an empty submission.
    await user.click(within(dialog).getByRole('button', { name: /add service/i }));
    expect(await within(dialog).findByText('Name must be at least 2 characters')).toBeInTheDocument();
    expect(within(dialog).getByText('URL is required')).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();

    await user.type(within(dialog).getByLabelText('Service name'), 'Docs Site');
    await user.type(within(dialog).getByLabelText('Endpoint URL'), 'https://docs.example.com/');
    await user.click(within(dialog).getByRole('button', { name: /add service/i }));

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith({
        name: 'Docs Site',
        url: 'https://docs.example.com/',
        intervalSec: 60,
        timeoutMs: 10000,
        slowThresholdMs: 2000,
        monitoringEnabled: true,
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('surfaces server-side validation errors on the matching field', async () => {
    listMock.mockResolvedValue(makePage([]));
    createMock.mockRejectedValue(
      new ApiError(422, 'VALIDATION_ERROR', 'Validation failed', [
        {
          path: 'url',
          message: 'This URL points to a private, loopback or reserved network address and cannot be monitored',
        },
      ]),
    );
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Add your first service' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Service name'), 'Internal Tool');
    await user.type(within(dialog).getByLabelText('Endpoint URL'), 'https://internal.example.com/');
    await user.click(within(dialog).getByRole('button', { name: /add service/i }));

    expect(
      await within(dialog).findByText(
        'This URL points to a private, loopback or reserved network address and cannot be monitored',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows an error state with retry when loading fails', async () => {
    listMock.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Could not load services')).toBeInTheDocument();
    expect(screen.getByText('The server could not complete the request')).toBeInTheDocument();

    listMock.mockResolvedValueOnce(makePage([makeService()]));
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Public API')).toBeInTheDocument();
  });

  it('debounces search and requests filtered results', async () => {
    listMock.mockResolvedValue(makePage([makeService()]));
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Public API');
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, limit: 10, search: undefined, status: 'all', enabled: 'all' }),
    );

    await user.type(screen.getByLabelText('Search services'), 'billing');

    await waitFor(
      () => {
        expect(listMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ page: 1, search: 'billing' }),
        );
      },
      { timeout: 2000 },
    );
  });
});
