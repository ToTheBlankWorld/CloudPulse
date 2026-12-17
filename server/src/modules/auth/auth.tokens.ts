import crypto from 'node:crypto';
import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken';
import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';

export const ACCESS_COOKIE = 'cp_access';
export const REFRESH_COOKIE = 'cp_refresh';
export const CSRF_COOKIE = 'cp_csrf';
export const CSRF_HEADER = 'x-csrf-token';

const TOKEN_ISSUER = 'cloudpulse-api';
const TOKEN_AUDIENCE = 'cloudpulse-web';
const ALGORITHM = 'HS256' as const;

export interface AccessTokenPayload extends JwtPayload {
  sub: string;
  tv: number;
  type: 'access';
}

export interface RefreshTokenPayload extends JwtPayload {
  sub: string;
  tv: number;
  type: 'refresh';
  jti: string;
}

function baseCookieOptions(): CookieOptions {
  const options: CookieOptions = {
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: '/',
  };
  if (env.cookieDomain) options.domain = env.cookieDomain;
  return options;
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function setCsrfCookie(res: Response, token: string = generateCsrfToken()): string {
  res.cookie(CSRF_COOKIE, token, {
    ...baseCookieOptions(),
    httpOnly: false, // Double-submit pattern: JavaScript must echo it in X-CSRF-Token.
    maxAge: env.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
  });
  return token;
}

export function signAccessToken(userId: string, tokenVersion: number): string {
  const payload: Omit<AccessTokenPayload, 'iat' | 'exp'> = {
    sub: userId,
    tv: tokenVersion,
    type: 'access',
  };
  const options: SignOptions = {
    algorithm: ALGORITHM,
    expiresIn: env.accessTokenTtlSeconds,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
  };
  return jwt.sign(payload, env.jwtAccessSecret, options);
}

export function signRefreshToken(userId: string, tokenVersion: number, jti: string): string {
  const payload: Omit<RefreshTokenPayload, 'iat' | 'exp'> = {
    sub: userId,
    tv: tokenVersion,
    type: 'refresh',
    jti,
  };
  const options: SignOptions = {
    algorithm: ALGORITHM,
    expiresIn: `${env.refreshTokenTtlDays}d`,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
  };
  return jwt.sign(payload, env.jwtRefreshSecret, options);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const payload = jwt.verify(token, env.jwtAccessSecret, {
      algorithms: [ALGORITHM],
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
    });
    if (typeof payload === 'string' || payload.type !== 'access') {
      throw new Error('Unexpected token type');
    }
    const sub = payload.sub;
    const tv = (payload as JwtPayload & { tv?: unknown }).tv;
    if (typeof sub !== 'string' || typeof tv !== 'number') {
      throw new Error('Malformed access token');
    }
    return payload as AccessTokenPayload;
  } catch {
    throw new AppError(401, 'Your session is invalid or has expired', 'UNAUTHENTICATED');
  }
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  try {
    const payload = jwt.verify(token, env.jwtRefreshSecret, {
      algorithms: [ALGORITHM],
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
    });
    if (typeof payload === 'string' || payload.type !== 'refresh') {
      throw new Error('Unexpected token type');
    }
    const { sub, tv, jti } = payload as JwtPayload & { tv?: unknown; jti?: unknown };
    if (typeof sub !== 'string' || typeof tv !== 'number' || typeof jti !== 'string') {
      throw new Error('Malformed refresh token');
    }
    return payload as RefreshTokenPayload;
  } catch {
    throw new AppError(401, 'Your session has expired. Please sign in again.', 'REFRESH_INVALID');
  }
}

export function refreshSessionExpiry(): Date {
  return new Date(Date.now() + env.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
): string {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...baseCookieOptions(),
    httpOnly: true,
    sameSite: 'lax',
    maxAge: env.accessTokenTtlSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...baseCookieOptions(),
    httpOnly: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: env.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
  });
  // Rotate the CSRF token whenever a new session is issued.
  return setCsrfCookie(res);
}

export function clearAuthCookies(res: Response): void {
  const common = baseCookieOptions();
  res.clearCookie(ACCESS_COOKIE, { ...common, httpOnly: true, sameSite: 'lax' });
  res.clearCookie(REFRESH_COOKIE, {
    ...common,
    httpOnly: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}
