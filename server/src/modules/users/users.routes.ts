import { Router, type Request, type Response } from 'express';
import { requireAuth, requireUser } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { authRateLimiter } from '../../middleware/rateLimit.js';
import { setAuthCookies } from '../auth/auth.tokens.js';
import * as authService from '../auth/auth.service.js';
import {
  changePasswordSchema,
  updateProfileSchema,
  type ChangePasswordInput,
  type UpdateProfileInput,
} from '../auth/auth.validators.js';

export const usersRouter = Router();

usersRouter.use(requireAuth);

usersRouter.patch('/me', validateBody(updateProfileSchema), async (req: Request, res: Response) => {
  const auth = requireUser(req);
  const user = await authService.updateProfile(auth.id, req.body as UpdateProfileInput);
  res.json({ user });
});

usersRouter.patch(
  '/me/password',
  authRateLimiter,
  validateBody(changePasswordSchema),
  async (req: Request, res: Response) => {
    const auth = requireUser(req);
    const result = await authService.changePassword(auth.id, req.body as ChangePasswordInput);
    setAuthCookies(res, result.tokens);
    res.json({ user: result.user });
  },
);
