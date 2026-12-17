import type { Request, RequestHandler } from 'express';
import { AppError } from './errorHandler.js';
import { UserModel } from '../modules/auth/user.model.js';
import { ACCESS_COOKIE, verifyAccessToken } from '../modules/auth/auth.tokens.js';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

/**
 * Verifies the access-token cookie AND confirms the token version still matches the
 * user record, so logout / password changes invalidate access tokens immediately.
 */
export const requireAuth: RequestHandler = async (req: Request, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || token.length === 0) {
    throw new AppError(401, 'Authentication required', 'UNAUTHENTICATED');
  }

  const payload = verifyAccessToken(token);
  const user = await UserModel.findById(payload.sub)
    .select('name email role tokenVersion')
    .lean();

  if (!user || (user.tokenVersion ?? 0) !== payload.tv) {
    throw new AppError(401, 'Your session is no longer valid. Please sign in again.', 'UNAUTHENTICATED');
  }

  req.user = {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: (user.role ?? 'user') as 'user' | 'admin',
  };
  next();
};

export function requireUser(req: Request): AuthenticatedUser {
  if (!req.user) {
    throw new AppError(401, 'Authentication required', 'UNAUTHENTICATED');
  }
  return req.user;
}
