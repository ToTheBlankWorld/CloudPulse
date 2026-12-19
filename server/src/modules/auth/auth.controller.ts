import type { Request, Response } from 'express';
import { AppError } from '../../middleware/errorHandler.js';
import { requireUser } from '../../middleware/auth.js';
import * as authService from './auth.service.js';
import { REFRESH_COOKIE, clearAuthCookies, setAuthCookies } from './auth.tokens.js';
import type { LoginInput, RegisterInput, VerifyRegistrationInput } from './auth.validators.js';
import { toPublicUser, UserModel } from './user.model.js';

export async function register(req: Request, res: Response): Promise<void> {
  const result = await authService.register(req.body as RegisterInput);
  res.status(202).json(result);
}

export async function verifyRegistration(req: Request, res: Response): Promise<void> {
  const result = await authService.verifyRegistration(req.body as VerifyRegistrationInput);
  setAuthCookies(res, result.tokens);
  res.status(201).json({ user: result.user });
}

export async function login(req: Request, res: Response): Promise<void> {
  const result = await authService.login(req.body as LoginInput);
  setAuthCookies(res, result.tokens);
  res.json({ user: result.user });
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (typeof token !== 'string' || token.length === 0) {
    throw new AppError(401, 'No active session. Please sign in.', 'REFRESH_INVALID');
  }
  try {
    const result = await authService.refresh(token);
    setAuthCookies(res, result.tokens);
    res.json({ user: result.user });
  } catch (error) {
    clearAuthCookies(res);
    throw error;
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[REFRESH_COOKIE];
  await authService.logout(typeof token === 'string' ? token : undefined);
  clearAuthCookies(res);
  res.status(204).send();
}

export async function me(req: Request, res: Response): Promise<void> {
  const auth = requireUser(req);
  const user = await UserModel.findById(auth.id);
  if (!user) {
    throw new AppError(401, 'Your account could not be found', 'UNAUTHENTICATED');
  }
  res.json({ user: toPublicUser(user) });
}

export function csrf(_req: Request, res: Response): void {
  res.json({ csrfToken: res.locals.csrfToken as string });
}
