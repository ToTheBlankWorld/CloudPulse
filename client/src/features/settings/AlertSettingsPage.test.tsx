import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AlertSettingsPage from '@/features/settings/AlertSettingsPage';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { updateProfileMock, userState } = vi.hoisted(() => ({
  updateProfileMock: vi.fn(),
  userState: { current: null as User | null },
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

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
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

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AlertSettingsPage />
    </QueryClientProvider>,
  );
}

describe('AlertSettingsPage', () => {
  beforeEach(() => {
    updateProfileMock.mockReset();
    userState.current = baseUser;
  });

  it('loads saved preferences and defaults the delivery address to the account email', () => {
    renderPage();

    expect(screen.getByRole('switch', { name: 'Email alerts' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'When a service goes down' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'When a service recovers' })).not.toBeChecked();
    expect(screen.getByText(/Currently delivering to alex@example\.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeDisabled();
  });

  it('disables dependent switches when email alerts are turned off', async () => {
    const user = userEvent.setup();
    renderPage();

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
    updateProfileMock.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete the request'));
    const user = userEvent.setup();
    renderPage();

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
});
