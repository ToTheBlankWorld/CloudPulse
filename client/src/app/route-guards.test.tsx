import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { GuestOnly, RequireAuth, resolvePostAuthPath } from '@/app/route-guards';

const { authState } = vi.hoisted(() => ({
  authState: {
    current: { user: null as { id: string } | null, isLoading: false },
  },
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => authState.current,
}));

function renderGuarded(initialEntry: string | { pathname: string; state?: unknown }) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/login"
          element={
            <GuestOnly>
              <div>Login screen</div>
            </GuestOnly>
          }
        />
        <Route
          path="/protected"
          element={
            <RequireAuth>
              <div>Protected content</div>
            </RequireAuth>
          }
        />
        <Route
          path="/register"
          element={
            <GuestOnly>
              <div>Register screen</div>
            </GuestOnly>
          }
        />
        <Route path="/history" element={<div>History screen</div>} />
        <Route path="/" element={<div>Home screen</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('route guards', () => {
  beforeEach(() => {
    authState.current = { user: null, isLoading: false };
  });

  it('shows a session loader while auth state is resolving and renders children for signed-in users', () => {
    authState.current = { user: null, isLoading: true };
    const { unmount } = renderGuarded('/protected');
    expect(screen.getByText('Verifying session…')).toBeInTheDocument();
    expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
    unmount();

    authState.current = { user: { id: 'u1' }, isLoading: false };
    renderGuarded('/protected');
    expect(screen.getByText('Protected content')).toBeInTheDocument();
  });

  it('redirects signed-out visitors from protected routes to the login screen', () => {
    renderGuarded('/protected');
    expect(screen.getByText('Login screen')).toBeInTheDocument();
    expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
  });

  it('keeps signed-out visitors on guest-only pages and redirects signed-in users home', () => {
    const { unmount } = renderGuarded('/register');
    expect(screen.getByText('Register screen')).toBeInTheDocument();
    unmount();

    authState.current = { user: { id: 'u1' }, isLoading: false };
    renderGuarded('/register');
    expect(screen.getByText('Home screen')).toBeInTheDocument();
    expect(screen.queryByText('Register screen')).not.toBeInTheDocument();
  });

  it('sends a just-authenticated user back to the originally requested in-app route', () => {
    authState.current = { user: { id: 'u1' }, isLoading: false };
    renderGuarded({ pathname: '/login', state: { from: '/history?range=7d' } });
    expect(screen.getByText('History screen')).toBeInTheDocument();
  });

  it('only resolves safe in-app post-auth paths and falls back to the overview', () => {
    expect(resolvePostAuthPath({ from: '/services/abc?tab=checks' })).toBe(
      '/services/abc?tab=checks',
    );
    expect(resolvePostAuthPath({ from: '/history?range=7d' })).toBe('/history?range=7d');
    expect(resolvePostAuthPath({ from: '//evil.example/phish' })).toBe('/');
    expect(resolvePostAuthPath({ from: 'https://evil.example' })).toBe('/');
    expect(resolvePostAuthPath({ from: '/\\evil.example' })).toBe('/');
    expect(resolvePostAuthPath({ from: '/login' })).toBe('/');
    expect(resolvePostAuthPath({ from: '/register' })).toBe('/');
    expect(resolvePostAuthPath({ from: 42 })).toBe('/');
    expect(resolvePostAuthPath(null)).toBe('/');
    expect(resolvePostAuthPath({})).toBe('/');
  });
});
