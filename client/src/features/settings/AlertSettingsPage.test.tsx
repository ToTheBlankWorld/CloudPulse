import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AlertSettingsPage from '@/features/settings/AlertSettingsPage';
import { ApiError } from '@/services/api';
import type {
  AlertDeliveryStatus,
  AlertRecord,
  Paginated,
  User,
} from '@/types/api';

const {
  updateProfileMock,
  userState,
  toastMock,
  deliveryStatusMock,
  listAlertsMock,
  sendTestMock,
} = vi.hoisted(() => ({
  updateProfileMock: vi.fn(),
  userState: { current: null as User | null },
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  deliveryStatusMock: vi.fn(),
  listAlertsMock: vi.fn(),
  sendTestMock: vi.fn(),
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ user: userState.current }),
}));

vi.mock('@/services/users', () => ({
  usersApi: {
    updateProfile: updateProfileMock,
    changePassword: vi.fn(),
  },
}));

vi.mock('@/services/alerts', () => ({
  alertsApi: {
    deliveryStatus: deliveryStatusMock,
    list: listAlertsMock,
    sendTest: sendTestMock,
  },
}));

vi.mock('sonner', () => ({
  toast: toastMock,
}));

const baseUser: User = {
  id: '507f1f77bcf86cd799439001',
  name: 'Alex Morgan',
  email: 'alex@example.com',
  role: 'user',
  alertPreferences: {
    emailEnabled: true,
    notifyOnDown: true,
    notifyOnRecovery: false,
    alertEmail: null,
  },
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:00:00.000Z',
};

const SKIP_REASON =
  'SMTP is not configured on the server, so the alert was recorded as skipped instead of sent.';

const unconfiguredStatus: AlertDeliveryStatus = {
  configured: false,
  provider: 'none',
  alertsEnabled: true,
  skipReason: SKIP_REASON,
};

const configuredStatus: AlertDeliveryStatus = {
  configured: true,
  provider: 'smtp',
  alertsEnabled: true,
  skipReason: null,
};

function emptyPage(): Paginated<AlertRecord> {
  return {
    items: [],
    pagination: { page: 1, limit: 8, total: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
  };
}

function makeAlert(overrides: Partial<AlertRecord> = {}): AlertRecord {
  return {
    id: '507f1f77bcf86cd799439051',
    serviceId: '507f1f77bcf86cd799439011',
    serviceName: 'Public API',
    incidentId: '507f1f77bcf86cd799439021',
    type: 'down',
    channel: 'email',
    recipient: 'alex@example.com',
    subject: '[CloudPulse] Public API is down',
    status: 'sent',
    provider: 'smtp',
    detail: 'Accepted by the SMTP server.',
    sentAt: '2026-12-17T10:00:00.000Z',
    createdAt: '2026-12-17T10:00:00.000Z',
    updatedAt: '2026-12-17T10:00:00.000Z',
    ...overrides,
  };
}

function makeAlertPage(items: AlertRecord[]): Paginated<AlertRecord> {
  return {
    items,
    pagination: {
      page: 1,
      limit: 8,
      total: items.length,
      totalPages: 1,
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
        <AlertSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AlertSettingsPage', () => {
  beforeEach(() => {
    updateProfileMock.mockReset();
    deliveryStatusMock.mockReset();
    listAlertsMock.mockReset();
    sendTestMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.warning.mockReset();
    userState.current = baseUser;
    deliveryStatusMock.mockResolvedValue(unconfiguredStatus);
    listAlertsMock.mockResolvedValue(emptyPage());
  });

  it('loads saved preferences and defaults the delivery address to the account email', async () => {
    renderPage();

    await screen.findByText('Not configured');
    expect(screen.getByRole('switch', { name: 'Email alerts' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'When a service goes down' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'When a service recovers' })).not.toBeChecked();
    expect(screen.getByText(/Currently delivering to alex@example\.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeDisabled();
  });

  it('disables dependent switches when email alerts are turned off', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Not configured');
    expect(screen.getByRole('switch', { name: 'When a service goes down' })).toBeEnabled();
    await user.click(screen.getByRole('switch', { name: 'Email alerts' }));

    expect(screen.getByRole('switch', { name: 'When a service goes down' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'When a service recovers' })).toBeDisabled();
  });

  it('saves updated preferences with a custom delivery address', async () => {
    updateProfileMock.mockResolvedValue({
      ...baseUser,
      alertPreferences: {
        emailEnabled: true,
        notifyOnDown: false,
        notifyOnRecovery: true,
        alertEmail: 'oncall@example.com',
      },
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Not configured');
    await user.click(screen.getByRole('switch', { name: 'When a service goes down' }));
    await user.click(screen.getByRole('switch', { name: 'When a service recovers' }));
    await user.type(screen.getByLabelText(/delivery address/i), 'oncall@example.com');
    expect(screen.getByText(/Currently delivering to oncall@example\.com/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    await waitFor(() =>
      expect(updateProfileMock).toHaveBeenCalledWith({
        alertPreferences: {
          emailEnabled: true,
          notifyOnDown: false,
          notifyOnRecovery: true,
          alertEmail: 'oncall@example.com',
        },
      }),
    );
    // After saving, the form is clean again.
    await waitFor(() => expect(screen.getByRole('button', { name: /save preferences/i })).toBeDisabled());
  });

  it('validates the delivery address before submitting', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Not configured');
    await user.type(screen.getByLabelText(/delivery address/i), 'not-an-email');
    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(updateProfileMock).not.toHaveBeenCalled();
  });

  it('sends null when clearing a custom delivery address and surfaces API errors', async () => {
    userState.current = {
      ...baseUser,
      alertPreferences: { ...baseUser.alertPreferences, alertEmail: 'old@example.com' },
    };
    updateProfileMock.mockRejectedValueOnce(
      new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'),
    );
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Not configured');
    const input = screen.getByLabelText(/delivery address/i);
    expect(input).toHaveValue('old@example.com');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    await waitFor(() =>
      expect(updateProfileMock).toHaveBeenCalledWith({
        alertPreferences: {
          emailEnabled: true,
          notifyOnDown: true,
          notifyOnRecovery: false,
          alertEmail: null,
        },
      }),
    );
    expect(await screen.findByText('The server could not complete the request')).toBeInTheDocument();
  });

  it('reports unconfigured email delivery honestly', async () => {
    renderPage();

    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('Provider: none')).toBeInTheDocument();
    expect(screen.getByText(SKIP_REASON)).toBeInTheDocument();
    expect(screen.queryByText('SMTP ready')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send test email/i })).toBeEnabled();
  });

  it('shows SMTP ready when the server can deliver email', async () => {
    deliveryStatusMock.mockResolvedValue(configuredStatus);
    renderPage();

    expect(await screen.findByText('SMTP ready')).toBeInTheDocument();
    expect(screen.getByText('Provider: SMTP')).toBeInTheDocument();
    expect(screen.getByText(/delivered through the SMTP server configured/i)).toBeInTheDocument();
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
  });

  it('sends a test email, reports the sent outcome and refreshes the log', async () => {
    deliveryStatusMock.mockResolvedValue(configuredStatus);
    sendTestMock.mockResolvedValue(
      makeAlert({
        id: '507f1f77bcf86cd799439052',
        type: 'test',
        serviceId: null,
        serviceName: null,
        incidentId: null,
        subject: '[CloudPulse] Test alert',
        status: 'sent',
        sentAt: new Date().toISOString(),
      }),
    );
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('SMTP ready');
    const callsBefore = listAlertsMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: /send test email/i }));

    await waitFor(() => expect(sendTestMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        'Test email sent to alex@example.com',
        { description: 'Accepted by the SMTP server.' },
      ),
    );
    await waitFor(() =>
      expect(listAlertsMock.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('reports skipped test alerts with the server reason instead of claiming success', async () => {
    sendTestMock.mockResolvedValue(
      makeAlert({
        id: '507f1f77bcf86cd799439053',
        type: 'test',
        serviceId: null,
        serviceName: null,
        incidentId: null,
        subject: '[CloudPulse] Test alert',
        status: 'skipped',
        provider: 'none',
        detail: SKIP_REASON,
        sentAt: null,
      }),
    );
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Not configured');
    await user.click(screen.getByRole('button', { name: /send test email/i }));

    await waitFor(() =>
      expect(toastMock.warning).toHaveBeenCalledWith('Test alert recorded as skipped', {
        description: SKIP_REASON,
      }),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('surfaces failed test email outcomes and request errors', async () => {
    deliveryStatusMock.mockResolvedValue(configuredStatus);
    sendTestMock.mockResolvedValueOnce(
      makeAlert({
        id: '507f1f77bcf86cd799439054',
        type: 'test',
        serviceId: null,
        serviceName: null,
        incidentId: null,
        status: 'failed',
        detail: 'SMTP delivery failed. Check the server SMTP settings and logs.',
        sentAt: null,
      }),
    );
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('SMTP ready');
    await user.click(screen.getByRole('button', { name: /send test email/i }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Test email could not be delivered', {
        description: 'SMTP delivery failed. Check the server SMTP settings and logs.',
      }),
    );

    toastMock.error.mockReset();
    sendTestMock.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'Too many test alerts requested.'));
    await user.click(screen.getByRole('button', { name: /send test email/i }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Could not request a test email', {
        description: 'Too many test alerts requested.',
      }),
    );
  });

  it('renders the alert delivery log with types, service links and real outcomes', async () => {
    listAlertsMock.mockResolvedValue(
      makeAlertPage([
        makeAlert({
          id: '507f1f77bcf86cd799439061',
          type: 'test',
          serviceId: null,
          serviceName: null,
          incidentId: null,
          subject: '[CloudPulse] Test alert',
          status: 'skipped',
          provider: 'none',
          detail: SKIP_REASON,
          sentAt: null,
        }),
        makeAlert({
          id: '507f1f77bcf86cd799439062',
          type: 'recovery',
          subject: '[CloudPulse] Public API recovered',
          status: 'failed',
          detail: 'SMTP delivery failed. Check the server SMTP settings and logs.',
          sentAt: null,
          recipient: 'oncall@example.com',
        }),
        makeAlert(),
      ]),
    );
    renderPage();

    expect(await screen.findByText('Down')).toBeInTheDocument();
    expect(screen.getByText('Recovery')).toBeInTheDocument();
    expect(screen.getByText('Test')).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();
    expect(screen.getByText('Accepted by the SMTP server.')).toBeInTheDocument();
    expect(screen.getByText('oncall@example.com')).toBeInTheDocument();
    const serviceLinks = screen.getAllByRole('link', { name: 'Public API' });
    expect(serviceLinks).toHaveLength(2);
    for (const link of serviceLinks) {
      expect(link).toHaveAttribute('href', '/services/507f1f77bcf86cd799439011');
    }
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 1–3 of 3 alerts');
    expect(listAlertsMock).toHaveBeenCalledWith({ page: 1, limit: 8 });
  });

  it('shows an empty delivery log and recovers from a log loading error', async () => {
    listAlertsMock.mockRejectedValueOnce(
      new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'),
    );
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Could not load the alert delivery log')).toBeInTheDocument();
    expect(screen.getByText('The server could not complete the request')).toBeInTheDocument();

    listAlertsMock.mockResolvedValueOnce(emptyPage());
    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(await screen.findByText('No alerts recorded yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh/i })).toBeInTheDocument();
  });
});
