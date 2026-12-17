import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LoginPage from '@/features/auth/LoginPage';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { loginMock } = vi.hoisted(() => ({ loginMock: vi.fn() }));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ login: loginMock }),
}));

const fakeUser: User = {
  id: '507f1f77bcf86cd799439011',
  name: 'Test Operator',
  email: 'operator@example.com',
  role: 'user',
  alertPreferences: {
    emailEnabled: true,
    notifyOnDown: true,
    notifyOnRecovery: true,
    alertEmail: null,
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<div>dashboard-home</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('LoginPage', () => {
  it('shows client-side validation errors and does not call the API for empty fields', async () => {
    const user = userEvent.setup();
    loginMock.mockReset();
    renderLogin();

    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(loginMock).not.toHaveBeenCalled();
  });

  it('submits valid credentials and navigates to the dashboard', async () => {
    const user = userEvent.setup();
    loginMock.mockReset();
    loginMock.mockResolvedValue(fakeUser);
    renderLogin();

    await user.type(screen.getByLabelText('Email address'), 'operator@example.com');
    await user.type(screen.getByLabelText('Password'), 'CloudPulse123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByText('dashboard-home')).toBeInTheDocument();
    expect(loginMock).toHaveBeenCalledWith({
      email: 'operator@example.com',
      password: 'CloudPulse123',
    });
  });

  it('surfaces API errors without navigating away', async () => {
    const user = userEvent.setup();
    loginMock.mockReset();
    loginMock.mockRejectedValue(new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'));
    renderLogin();

    await user.type(screen.getByLabelText('Email address'), 'operator@example.com');
    await user.type(screen.getByLabelText('Password'), 'WrongPassword1');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    expect(screen.queryByText('dashboard-home')).not.toBeInTheDocument();
  });

  it('toggles password visibility', async () => {
    const user = userEvent.setup();
    renderLogin();
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
  });
});
