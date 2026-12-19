import { Router } from 'express';
import { validateBody } from '../../middleware/validate.js';
import { authRateLimiter } from '../../middleware/rateLimit.js';
import { requireAuth } from '../../middleware/auth.js';
import * as authController from './auth.controller.js';
import { loginSchema, registerSchema, verifyRegistrationSchema } from './auth.validators.js';

export const authRouter = Router();

authRouter.get('/csrf', authController.csrf);
authRouter.post('/register', authRateLimiter, validateBody(registerSchema), authController.register);
authRouter.post(
  '/register/verify',
  authRateLimiter,
  validateBody(verifyRegistrationSchema),
  authController.verifyRegistration,
);
authRouter.post('/login', authRateLimiter, validateBody(loginSchema), authController.login);
authRouter.post('/refresh', authController.refresh);
authRouter.post('/logout', authController.logout);
authRouter.get('/me', requireAuth, authController.me);
