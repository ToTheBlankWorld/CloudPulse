import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, abortActiveRequests } from '@/services/api';
import {
  authApi,
  type LoginInput,
  type RegisterInput,
  type RegistrationStartResponse,
  type VerifyRegistrationInput,
} from '@/services/auth';
import type { User } from '@/types/api';

const AUTH_QUERY_KEY = ['auth', 'me'] as const;

interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (input: LoginInput) => Promise<User>;
  register: (input: RegisterInput) => Promise<RegistrationStartResponse>;
  verifyRegistration: (input: VerifyRegistrationInput) => Promise<User>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  // Updates the session and drops every other cached query from a previous identity.
  // The mounted `useQuery` observer for `['auth', 'me']` must stay attached, so the
  // cache is pruned selectively instead of calling `queryClient.clear()`.
  //
  // Active queries (the page being left during sign-out) are reset in place rather
  // than removed: removing a query that still has mounted observers makes those
  // observers build a fresh entry and refetch after the auth cookies were cleared,
  // producing a burst of unauthorized requests and console errors. Resetting keeps
  // the same query identity and clears its data, so a transient re-render cannot
  // trigger an unauthenticated fetch while the route guard unmounts the page.
  const applySession = useCallback(
    (user: User | null) => {
      void queryClient.cancelQueries();
      const cache = queryClient.getQueryCache();
      for (const query of cache.findAll({
        predicate: (candidate) =>
          candidate.queryKey[0] !== 'auth' || candidate.queryKey[1] !== 'me',
      })) {
        if (query.getObserversCount() > 0) {
          query.reset();
        } else {
          cache.remove(query);
        }
      }
      queryClient.setQueryData(AUTH_QUERY_KEY, user);
    },
    [queryClient],
  );

  const meQuery = useQuery<User | null>({
    queryKey: AUTH_QUERY_KEY,
    queryFn: async () => {
      try {
        return await authApi.me();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const loginMutation = useMutation({
    mutationFn: authApi.login,
    onSuccess: (user) => {
      // Wipe any cached data from a previous identity before switching sessions.
      applySession(user);
    },
  });

  const registerMutation = useMutation({
    mutationFn: authApi.register,
  });

  const verifyRegistrationMutation = useMutation({
    mutationFn: authApi.verifyRegistration,
    onSuccess: (user) => {
      // The session is issued by the server only after OTP verification succeeds.
      applySession(user);
    },
  });

  const login = useCallback((input: LoginInput) => loginMutation.mutateAsync(input), [loginMutation]);
  const register = useCallback(
    (input: RegisterInput) => registerMutation.mutateAsync(input),
    [registerMutation],
  );
  const verifyRegistration = useCallback(
    (input: VerifyRegistrationInput) => verifyRegistrationMutation.mutateAsync(input),
    [verifyRegistrationMutation],
  );

  const logout = useCallback(async () => {
    // Cancel active queries and abort their network requests before the server
    // bumps the token version: any request still in flight would otherwise come
    // back 401 after cookies are cleared and surface as console errors.
    await queryClient.cancelQueries();
    abortActiveRequests();
    try {
      await authApi.logout();
    } finally {
      applySession(null);
    }
  }, [applySession, queryClient]);

  const refreshUser = useCallback(async () => {
    const user = await authApi.me();
    queryClient.setQueryData(AUTH_QUERY_KEY, user);
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: meQuery.data ?? null,
      isLoading: meQuery.isPending,
      isAuthenticated: Boolean(meQuery.data),
      login,
      register,
      verifyRegistration,
      logout,
      refreshUser,
    }),
    [meQuery.data, meQuery.isPending, login, register, verifyRegistration, logout, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
