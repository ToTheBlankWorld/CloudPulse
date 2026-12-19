import { apiRequest } from '@/services/api';
import type { AuthResponse, User } from '@/types/api';

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegistrationStartResponse {
  verificationRequired: true;
  email: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface VerifyRegistrationInput {
  email: string;
  otp: string;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface UpdateProfileInput {
  name?: string;
  email?: string;
  alertPreferences?: {
    emailEnabled?: boolean;
    notifyOnDown?: boolean;
    notifyOnRecovery?: boolean;
    alertEmail?: string | null;
  };
}

export const authApi = {
  async me(): Promise<User> {
    const response = await apiRequest<AuthResponse>('/auth/me');
    return response.user;
  },
  async login(input: LoginInput): Promise<User> {
    const response = await apiRequest<AuthResponse>('/auth/login', {
      method: 'POST',
      body: input,
      skipRefresh: true,
    });
    return response.user;
  },
  async register(input: RegisterInput): Promise<RegistrationStartResponse> {
    return apiRequest<RegistrationStartResponse>('/auth/register', {
      method: 'POST',
      body: input,
      skipRefresh: true,
    });
  },
  async verifyRegistration(input: VerifyRegistrationInput): Promise<User> {
    const response = await apiRequest<AuthResponse>('/auth/register/verify', {
      method: 'POST',
      body: input,
      skipRefresh: true,
    });
    return response.user;
  },
  async logout(): Promise<void> {
    await apiRequest<void>('/auth/logout', { method: 'POST', skipRefresh: true });
  },
  async updateProfile(input: UpdateProfileInput): Promise<User> {
    const response = await apiRequest<AuthResponse>('/users/me', { method: 'PATCH', body: input });
    return response.user;
  },
  async changePassword(input: { currentPassword: string; newPassword: string }): Promise<User> {
    const response = await apiRequest<AuthResponse>('/users/me/password', {
      method: 'PATCH',
      body: input,
    });
    return response.user;
  },
};
