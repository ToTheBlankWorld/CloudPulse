import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import UserSettingsPage from '@/features/settings/UserSettingsPage';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { updateProfileMock, changePasswordMock, userState, toastMock } = vi.hoisted(() => ({
  updateProfileMock: vi.fn(),
  changePasswordMock: vi.fn(),
  userState: { current: null as User | null },
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ user: userState.current }),
}));

vi.mock('@/services/users', () => ({
  usersApi: {
    updateProfile: updateProfileMock,
    changePassword: changePasswordMock,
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
  alertPreferences: { emailEnabled: true, notifyOnDown: true, notifyOnRecovery: true, alertEmail: null },
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:00:00.000Z',
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <UserSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('UserSettingsPage', () => {
  beforeEach(() => {
    updateProfileMock.mockReset();
    changePasswordMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.warning.mockReset();
    userState.current = baseUser;
  });

  it('shows the account summary and starts with clean, disabled forms', () => {
    renderPage();

    expect(screen.getByRole('heading', { name: 'User settings' })).toBeInTheDocument();
    expect(screen.getAllByText('alex@example.com').length).toBeGreaterThan(0);
    expect(screen.getByText('Member since')).toBeInTheDocument();
    expect(screen.getByText('user')).toBeInTheDocument();
    expect(screen.getByLabelText('Full name')).toHaveValue('Alex Morgan');
    expect(screen.getByLabelText('Email address')).toHaveValue('alex@example.com');
    expect(screen.getByRole('button', { name: /save profile/i })).toBeDisabled();
  });

  it('saves profile changes and resets the dirty state', async () => {
    updateProfileMock.mockResolvedValue({
      ...baseUser,
      name: 'Alex Morgan II',
      email: 'alex.morgan@example.com',
    });
    const user = userEvent.setup();
    renderPage();

    const nameInput = screen.getByLabelText('Full name');
    await user.clear(nameInput);
    await user.type(nameInput, '  Alex Morgan II  ');
    const emailInput = screen.getByLabelText('Email address');
    await user.clear(emailInput);
    await user.type(emailInput, 'alex.morgan@example.com');
    await user.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() =>
      expect(updateProfileMock).toHaveBeenCalledWith({
        name: 'Alex Morgan II',
        email: 'alex.morgan@example.com',
      }),
    );
    expect(toastMock.success).toHaveBeenCalledWith('Profile updated');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /save profile/i })).toBeDisabled(),
    );
  });

  it('maps duplicate-email and validation errors from the profile endpoint', async () => {
    updateProfileMock.mockRejectedValueOnce(
      new ApiError(409, 'EMAIL_IN_USE', 'Email is already in use'),
    );
    const user = userEvent.setup();
    renderPage();

    const emailInput = screen.getByLabelText('Email address');
    await user.clear(emailInput);
    await user.type(emailInput, 'taken@example.com');
    await user.click(screen.getByRole('button', { name: /save profile/i }));

    expect(
      (await screen.findAllByText('An account with this email already exists')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');
  });

  it('validates the password form locally before calling the API', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('Current password'), 'CloudPulse123');
    await user.type(screen.getByLabelText('New password'), 'CloudPulse123');
    await user.type(screen.getByLabelText('Confirm new password'), 'Different456');
    await user.click(screen.getByRole('button', { name: /change password/i }));

    expect(
      await screen.findByText('New password must be different from your current password'),
    ).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(changePasswordMock).not.toHaveBeenCalled();
  });

  it('changes the password and confirms that other sessions were signed out', async () => {
    changePasswordMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('Current password'), 'CloudPulse123');
    await user.type(screen.getByLabelText('New password'), 'NewPassword456');
    await user.type(screen.getByLabelText('Confirm new password'), 'NewPassword456');
    await user.click(screen.getByRole('button', { name: /change password/i }));

    await waitFor(() =>
      expect(changePasswordMock).toHaveBeenCalledWith({
        currentPassword: 'CloudPulse123',
        newPassword: 'NewPassword456',
      }),
    );
    expect(toastMock.success).toHaveBeenCalledWith('Password changed', {
      description: 'Other sessions were signed out and this browser received fresh credentials.',
    });
    await waitFor(() => expect(screen.getByLabelText('Current password')).toHaveValue(''));
    expect(screen.getByLabelText('New password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm new password')).toHaveValue('');
  });

  it('maps an incorrect current password to the field instead of a generic failure', async () => {
    changePasswordMock.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_PASSWORD', 'Current password is incorrect'),
    );
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('Current password'), 'WrongPassword1');
    await user.type(screen.getByLabelText('New password'), 'NewPassword456');
    await user.type(screen.getByLabelText('Confirm new password'), 'NewPassword456');
    await user.click(screen.getByRole('button', { name: /change password/i }));

    expect((await screen.findAllByText('Current password is incorrect')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows a connection message when the profile API is unreachable', async () => {
    updateProfileMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    renderPage();

    const nameInput = screen.getByLabelText('Full name');
    await user.clear(nameInput);
    await user.type(nameInput, 'New Name');
    await user.click(screen.getByRole('button', { name: /save profile/i }));

    expect(
      await screen.findByText(
        'Unable to reach the CloudPulse API. Check your connection and try again.',
      ),
    ).toBeInTheDocument();
  });
});
