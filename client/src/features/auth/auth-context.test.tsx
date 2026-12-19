import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/features/auth/auth-context';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { authApiMock } = vi.hoisted(() => ({
  authApiMock: {
    me: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
    verifyRegistration: vi.fn(),
    logout: vi.fn(),
    updateProfile: vi.fn(),
    changePassword: vi.fn(),
  },
}));

vi.mock('@/services/auth', () => ({ authApi: authApiMock }));

const fakeUser: User = {
  id: '507f1f77bcf86cd799439011',
  name: 'Alex Morgan',
  email: 'alex@example.com',
  role: 'user',
  alertPreferences: { emailEnabled: true, notifyOnDown: true, notifyOnRecovery: true, alertEmail: null },
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:00:00.000Z',
};

function SessionProbe() {
  const { user, isLoading, login, logout } = useAuth();
  return (
    <div>
      <span data-testid="session-state">
        {isLoading ? 'loading' : user ? `${user.name} <${user.email}>` : 'signed-out'}
      </span>
      <button
        type="button"
        onClick={() => {
          void login({ email: 'alex@example.com', password: 'CloudPulse123' }).catch(() => undefined);
        }}
      >
        Test sign in
      </button>
      <button
        type="button"
        onClick={() => {
          void logout().catch(() => undefined);
        }}
      >
        Test sign out
      </button>
    </div>
  );
}

function renderProvider() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(['services', 'list'], { items: ['stale-from-previous-identity'] });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { queryClient, ...view };
}

describe('AuthProvider', () => {
  beforeEach(() => {
    for (const fn of Object.values(authApiMock)) fn.mockReset();
  });

  it('updates the mounted session observer on login and logout while pruning other cached queries', async () => {
    authApiMock.me.mockRejectedValueOnce(
      new ApiError(401, 'UNAUTHENTICATED', 'Authentication required'),
    );
    authApiMock.login.mockResolvedValueOnce(fakeUser);
    authApiMock.logout.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    const { queryClient } = renderProvider();

    expect(await screen.findByText('signed-out')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Test sign in' }));
    expect(await screen.findByText('Alex Morgan <alex@example.com>')).toBeInTheDocument();
    expect(queryClient.getQueryData(['services', 'list'])).toBeUndefined();

    queryClient.setQueryData(['services', 'list'], { items: ['stale-from-previous-identity'] });
    await user.click(screen.getByRole('button', { name: 'Test sign out' }));

    await waitFor(() => expect(screen.getByTestId('session-state')).toHaveTextContent('signed-out'));
    expect(authApiMock.logout).toHaveBeenCalledTimes(1);
    expect(authApiMock.me).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['services', 'list'])).toBeUndefined();
  });

  it('clears the local session even when the logout request fails', async () => {
    authApiMock.me.mockResolvedValueOnce(fakeUser);
    authApiMock.logout.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Server failure'));
    const user = userEvent.setup();
    const { queryClient } = renderProvider();

    expect(await screen.findByText('Alex Morgan <alex@example.com>')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test sign out' }));

    await waitFor(() => expect(screen.getByTestId('session-state')).toHaveTextContent('signed-out'));
    expect(queryClient.getQueryData(['services', 'list'])).toBeUndefined();
  });

  it('resets active queries in place on logout without refetching unauthenticated data', async () => {
    authApiMock.me.mockResolvedValueOnce(fakeUser);
    authApiMock.logout.mockResolvedValueOnce(undefined);
    const queryFn = vi.fn().mockResolvedValue({ items: ['active-service'] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    function ActiveQueryProbe() {
      const { user, logout } = useAuth();
      const query = useQuery({ queryKey: ['services', 'active'], queryFn, retry: false });
      return (
        <div>
          <span data-testid="active-query">{query.data ? query.data.items.join(',') : 'empty'}</span>
          <span data-testid="active-session">{user ? 'signed-in' : 'signed-out'}</span>
          <button
            type="button"
            onClick={() => {
              void logout().catch(() => undefined);
            }}
          >
            Sign out active
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ActiveQueryProbe />
        </AuthProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('active-service')).toBeInTheDocument();
    expect(queryFn).toHaveBeenCalledTimes(1);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out active' }));

    await waitFor(() =>
      expect(screen.getByTestId('active-session')).toHaveTextContent('signed-out'),
    );
    expect(queryClient.getQueryData(['services', 'active'])).toBeUndefined();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('does not apply a session when registration starts, and applies it only after OTP verification', async () => {
    authApiMock.me.mockRejectedValueOnce(
      new ApiError(401, 'UNAUTHENTICATED', 'Authentication required'),
    );
    authApiMock.register.mockResolvedValueOnce({
      verificationRequired: true,
      email: 'alex@example.com',
      expiresAt: '2026-12-17T10:10:00.000Z',
      resendAvailableAt: '2026-12-17T10:01:00.000Z',
    });
    authApiMock.verifyRegistration.mockResolvedValueOnce(fakeUser);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(['services', 'list'], { items: ['stale-from-previous-identity'] });

    function RegistrationProbe() {
      const { user, register, verifyRegistration } = useAuth();
      return (
        <div>
          <span data-testid="registration-session">
            {user ? `${user.name} <${user.email}>` : 'signed-out'}
          </span>
          <button
            type="button"
            onClick={() => {
              void register({
                name: 'Alex Morgan',
                email: 'alex@example.com',
                password: 'CloudPulse123',
              }).catch(() => undefined);
            }}
          >
            Start registration
          </button>
          <button
            type="button"
            onClick={() => {
              void verifyRegistration({ email: 'alex@example.com', otp: '123456' }).catch(
                () => undefined,
              );
            }}
          >
            Verify registration
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RegistrationProbe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('signed-out')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start registration' }));
    await waitFor(() => expect(authApiMock.register).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('registration-session')).toHaveTextContent('signed-out');
    expect(queryClient.getQueryData(['services', 'list'])).toEqual({
      items: ['stale-from-previous-identity'],
    });

    await user.click(screen.getByRole('button', { name: 'Verify registration' }));
    expect(await screen.findByText('Alex Morgan <alex@example.com>')).toBeInTheDocument();
    expect(authApiMock.verifyRegistration.mock.calls[0]?.[0]).toEqual({
      email: 'alex@example.com',
      otp: '123456',
    });
    expect(queryClient.getQueryData(['services', 'list'])).toBeUndefined();
  });

  it('cancels an in-flight active query before calling the logout endpoint', async () => {
    authApiMock.me.mockResolvedValueOnce(fakeUser);
    const queryFn = vi.fn().mockReturnValue(new Promise(() => undefined));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    let fetchStatusAtLogout: string | undefined;
    authApiMock.logout.mockImplementationOnce(async () => {
      fetchStatusAtLogout = queryClient.getQueryState(['services', 'inflight'])?.fetchStatus;
    });

    function InFlightProbe() {
      const { user, logout } = useAuth();
      const query = useQuery({ queryKey: ['services', 'inflight'], queryFn, retry: false });
      return (
        <div>
          <span data-testid="inflight-data">{query.data ? 'loaded' : 'empty'}</span>
          <span data-testid="inflight-session">{user ? 'signed-in' : 'signed-out'}</span>
          <button
            type="button"
            onClick={() => {
              void logout().catch(() => undefined);
            }}
          >
            Sign out inflight
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <InFlightProbe />
        </AuthProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId('inflight-session')).toHaveTextContent('signed-in'),
    );
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    expect(queryClient.getQueryState(['services', 'inflight'])?.fetchStatus).toBe('fetching');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out inflight' }));

    await waitFor(() =>
      expect(screen.getByTestId('inflight-session')).toHaveTextContent('signed-out'),
    );
    expect(fetchStatusAtLogout).toBe('idle');
    expect(queryClient.getQueryData(['services', 'inflight'])).toBeUndefined();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
