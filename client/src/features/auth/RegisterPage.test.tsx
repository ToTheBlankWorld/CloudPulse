import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import RegisterPage from '@/features/auth/RegisterPage';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { registerMock } = vi.hoisted(() => ({ registerMock: vi.fn() }));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ register: registerMock }),
}));

const fakeUser: User = {
  id: '507f1f77bcf86cd799439011',
  name: 'Alex Morgan',
  email: 'alex@example.com',
  role: 'user',
  alertPreferences: { emailEnabled: true, notifyOnDown: true, notifyOnRecovery: true, alertEmail: null },
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:00:00.000Z',
};

function renderRegister() {
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/" element={<div>Overview destination</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Full name'), 'Alex Morgan');
  await user.type(screen.getByLabelText('Email address'), 'alex@example.com');
  await user.type(screen.getByLabelText('Password'), 'CloudPulse123');
  await user.type(screen.getByLabelText('Confirm password'), 'CloudPulse123');
}

describe('RegisterPage', () => {
  beforeEach(() => {
    registerMock.mockReset();
  });

  it('validates name, email, password strength and confirmation before calling the API', async () => {
    const user = userEvent.setup();
    renderRegister();

    await user.type(screen.getByLabelText('Full name'), 'A');
    await user.type(screen.getByLabelText('Email address'), 'not-an-email');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.type(screen.getByLabelText('Confirm password'), 'different');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByText('Name must be at least 2 characters')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password must be at least 8 characters')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(registerMock).not.toHaveBeenCalled();
  });

  it('creates the account and navigates to the workspace', async () => {
    registerMock.mockResolvedValue(fakeUser);
    const user = userEvent.setup();
    renderRegister();

    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() =>
      expect(registerMock).toHaveBeenCalledWith({
        name: 'Alex Morgan',
        email: 'alex@example.com',
        password: 'CloudPulse123',
      }),
    );
    expect(await screen.findByText('Overview destination')).toBeInTheDocument();
  });

  it('maps server field issues and duplicate-email errors onto the form', async () => {
    registerMock
      .mockRejectedValueOnce(
        new ApiError(422, 'VALIDATION_ERROR', 'Request validation failed', [
          { path: 'email', message: 'Email domain is not allowed' },
        ]),
      )
      .mockRejectedValueOnce(
        new ApiError(409, 'EMAIL_IN_USE', 'An account with this email already exists'),
      );
    const user = userEvent.setup();
    renderRegister();

    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));
    expect(await screen.findByText('Email domain is not allowed')).toBeInTheDocument();
    expect(screen.getByText('Request validation failed')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /create account/i }));
    expect(
      (await screen.findAllByText('An account with this email already exists')).length,
    ).toBeGreaterThan(0);
  });

  it('shows a connection message when the API is unreachable', async () => {
    registerMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    renderRegister();

    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(
      await screen.findByText(
        'Unable to reach the CloudPulse API. Check your connection and try again.',
      ),
    ).toBeInTheDocument();
  });
});
