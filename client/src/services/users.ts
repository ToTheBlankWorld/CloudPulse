import { apiRequest } from '@/services/api';
import type { User, UserAlertPreferences } from '@/types/api';

export interface UpdateProfileInput {
  name?: string;
  email?: string;
  alertPreferences?: Partial<UserAlertPreferences>;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export const usersApi = {
  async updateProfile(input: UpdateProfileInput): Promise<User> {
    const response = await apiRequest<{ user: User }>('/users/me', {
      method: 'PATCH',
      body: input,
    });
    return response.user;
  },

  async changePassword(input: ChangePasswordInput): Promise<User> {
    const response = await apiRequest<{ user: User }>('/users/me/password', {
      method: 'PATCH',
      body: input,
    });
    return response.user;
  },
};
