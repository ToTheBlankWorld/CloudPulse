import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import RegisterPage from '@/features/auth/RegisterPage';
import { ApiError } from '@/services/api';
import type { User } from '@/types/api';

const { registerMock, verifyRegistrationMock } = vi.hoisted(() => ({
  registerMock: vi.fn(),
  verifyRegistrationMock: vi.fn(),
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ register: registerMock, verifyRegistration: verifyRegistrationMock }),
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

function startResponse(overrides: Partial<{
  email: string;
  expiresAt: string;
  resendAvailableAt: string;
}> = {}) {
  const now = Date.now();
  return {
    verificationRequired: true as const,
    email: 'alex@example.com',
    expiresAt: new Date(now + 10 * 60_000).toISOString(),
    resendAvailableAt: new Date(now + 60_000).toISOString(),
    ...overrides,
  };
}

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

async function startVerification(user: ReturnType<typeof userEvent.setup>) {
  registerMock.mockResolvedValueOnce(startResponse());
  await fillValidForm(user);
  await user.click(screen.getByRole('button', { name: /create account/i }));
  await screen.findByRole('heading', { name: 'Verify your email address' });
}

describe('RegisterPage', () => {
  beforeEach(() => {
    registerMock.mockReset();
    verifyRegistrationMock.mockReset();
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

  it('requests a verification code, withholds account creation until the OTP is submitted, then navigates to the workspace', async () => {
    verifyRegistrationMock.mockResolvedValueOnce(fakeUser);
    const user = userEvent.setup();
    renderRegister();

    await fillValidForm(user);
    registerMock.mockResolvedValueOnce(startResponse());
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('heading', { name: 'Verify your email address' })).toBeInTheDocument();
    expect(
      screen.getByText('Enter the 6-digit code we sent to alex@example.com to finish creating your account.'),
    ).toBeInTheDocument();
    expect(registerMock).toHaveBeenCalledWith({
      name: 'Alex Morgan',
      email: 'alex@example.com',
      password: 'CloudPulse123',
    });
    expect(verifyRegistrationMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Overview destination')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resend code in \d+s/i })).toBeDisabled();

    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and create account' }));

    await waitFor(() =>
      expect(verifyRegistrationMock).toHaveBeenCalledWith({
        email: 'alex@example.com',
        otp: '123456',
      }),
    );
    expect(await screen.findByText('Overview destination')).toBeInTheDocument();
  });

  it('rejects a malformed code locally and surfaces an OTP_INVALID error from the server', async () => {
    const user = userEvent.setup();
    renderRegister();
    await startVerification(user);

    await user.type(screen.getByLabelText('Verification code'), '123');
    await user.click(screen.getByRole('button', { name: 'Verify and create account' }));
    expect(
      await screen.findByText('Enter the 6-digit verification code from your email.'),
    ).toBeInTheDocument();
    expect(verifyRegistrationMock).not.toHaveBeenCalled();

    verifyRegistrationMock.mockRejectedValueOnce(
      new ApiError(
        400,
        'OTP_INVALID',
        'Incorrect verification code. 4 attempts remaining.',
        { attemptsRemaining: 4 },
      ),
    );
    await user.type(screen.getByLabelText('Verification code'), '456');
    await user.click(screen.getByRole('button', { name: 'Verify and create account' }));

    expect(
      (await screen.findAllByText('Incorrect verification code. 4 attempts remaining.')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Overview destination')).not.toBeInTheDocument();
  });

  it('supports resending once the cooldown has elapsed and going back to edit details', async () => {
    const user = userEvent.setup();
    renderRegister();
    registerMock.mockResolvedValueOnce(
      startResponse({ resendAvailableAt: new Date(Date.now() - 1_000).toISOString() }),
    );
    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));
    await screen.findByRole('heading', { name: 'Verify your email address' });

    registerMock.mockResolvedValueOnce(startResponse());
    await user.click(screen.getByRole('button', { name: 'Resend code' }));
    await waitFor(() => expect(registerMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: /resend code in \d+s/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Create your CloudPulse account' })).toBeInTheDocument();
    expect(screen.getByLabelText('Full name')).toHaveValue('Alex Morgan');
  });

  it('shows an expired state with a new-code action instead of allowing expired OTP submission', async () => {
    const user = userEvent.setup();
    renderRegister();
    registerMock.mockResolvedValueOnce(
      startResponse({
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
        resendAvailableAt: new Date(Date.now() - 1_000).toISOString(),
      }),
    );
    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('heading', { name: 'Verify your email address' })).toBeInTheDocument();
    expect(screen.getByText('This code has expired. Request a new code to continue.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify and create account' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeEnabled();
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

  it('shows a connection message if OTP verification cannot reach the API', async () => {
    const user = userEvent.setup();
    renderRegister();
    await startVerification(user);
    verifyRegistrationMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and create account' }));

    expect(
      (await screen.findAllByText(
        'Unable to reach the CloudPulse API. Check your connection and try again.',
      )).length,
    ).toBeGreaterThan(0);
  });
});
