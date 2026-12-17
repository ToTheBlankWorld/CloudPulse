import { isApiError } from '@/services/api';

/** Extracts a safe, user-facing message from an API or network error. */
export function getErrorMessage(error: unknown, fallback: string): string {
  if (isApiError(error)) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
