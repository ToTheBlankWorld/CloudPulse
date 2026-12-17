import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AppError } from '../../middleware/errorHandler.js';
import {
  MAX_ACTIVE_SESSIONS,
  PASSWORD_SALT_ROUNDS,
  UserModel,
  toPublicUser,
  type PublicUser,
  type UserDocument,
} from './user.model.js';
import {
  refreshSessionExpiry,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from './auth.tokens.js';
import type { ChangePasswordInput, LoginInput, RegisterInput } from './auth.validators.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult {
  user: PublicUser;
  tokens: AuthTokens;
}

// Cost-matched dummy hash used to keep login timing similar for unknown accounts.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('cloudpulse-timing-equalizer-1', PASSWORD_SALT_ROUNDS);

function issueTokens(user: UserDocument, jti: string): AuthTokens {
  return {
    accessToken: signAccessToken(String(user._id), user.tokenVersion ?? 0),
    refreshToken: signRefreshToken(String(user._id), user.tokenVersion ?? 0, jti),
  };
}

function addSession(user: UserDocument): string {
  const now = new Date();
  const jti = crypto.randomUUID();
  user.sessions.push({ jti, createdAt: now, expiresAt: refreshSessionExpiry() });
  // Drop expired sessions, then cap active sessions to the most recent ones.
  const active = user.sessions.filter((session) => session.expiresAt.getTime() > now.getTime());
  active.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const kept = active.slice(0, MAX_ACTIVE_SESSIONS - 1);
  user.sessions.splice(0, user.sessions.length);
  for (const session of kept) user.sessions.push(session);
  user.sessions.push({ jti, createdAt: now, expiresAt: refreshSessionExpiry() });
  return jti;
}

export async function register(input: RegisterInput): Promise<AuthResult> {
  const existing = await UserModel.exists({ email: input.email });
  if (existing) {
    throw new AppError(409, 'An account with this email already exists', 'EMAIL_IN_USE');
  }

  const passwordHash = await bcrypt.hash(input.password, PASSWORD_SALT_ROUNDS);
  const jti = crypto.randomUUID();
  let user: UserDocument;
  try {
    user = await UserModel.create({
      name: input.name,
      email: input.email,
      passwordHash,
      sessions: [{ jti, createdAt: new Date(), expiresAt: refreshSessionExpiry() }],
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      throw new AppError(409, 'An account with this email already exists', 'EMAIL_IN_USE');
    }
    throw error;
  }

  return { user: toPublicUser(user), tokens: issueTokens(user, jti) };
}

export async function login(input: LoginInput): Promise<AuthResult> {
  const user = await UserModel.findOne({ email: input.email }).select('+passwordHash');
  if (!user) {
    await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH);
    throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const passwordMatches = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordMatches) {
    throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const jti = addSession(user);
  await user.save();

  return { user: toPublicUser(user), tokens: issueTokens(user, jti) };
}

/**
 * Rotates the refresh session: verifies the refresh token, confirms the session id (jti)
 * is still active for the user, replaces it with a fresh jti and issues a new token pair.
 */
export async function refresh(refreshToken: string): Promise<AuthResult> {
  const payload = verifyRefreshToken(refreshToken);
  const user = await UserModel.findById(payload.sub);
  if (!user || (user.tokenVersion ?? 0) !== payload.tv) {
    throw new AppError(401, 'Your session is no longer valid. Please sign in again.', 'REFRESH_INVALID');
  }

  const now = new Date();
  const session = user.sessions.find((item) => item.jti === payload.jti);
  if (!session || session.expiresAt.getTime() <= now.getTime()) {
    throw new AppError(401, 'Your session is no longer valid. Please sign in again.', 'REFRESH_INVALID');
  }

  const newJti = crypto.randomUUID();
  session.jti = newJti;
  session.createdAt = now;
  session.expiresAt = refreshSessionExpiry();

  // Prune other expired sessions while we are already writing.
  const active = user.sessions.filter((item) => item.expiresAt.getTime() > now.getTime());
  user.sessions.splice(0, user.sessions.length);
  for (const item of active) user.sessions.push(item);
  await user.save();

  return { user: toPublicUser(user), tokens: issueTokens(user, newJti) };
}

/**
 * Revokes the session family. A valid refresh token is required to prove ownership;
 * successful logout bumps the token version so existing access tokens are rejected
 * immediately (all devices are signed out, which is documented behaviour).
 */
export async function logout(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  try {
    const payload = verifyRefreshToken(refreshToken);
    await UserModel.updateOne(
      { _id: payload.sub, tokenVersion: payload.tv, 'sessions.jti': payload.jti },
      { $inc: { tokenVersion: 1 }, $set: { sessions: [] } },
    );
  } catch {
    // Expired or malformed refresh tokens are already unusable; nothing to revoke.
  }
}

export async function updateProfile(userId: string, input: {
  name?: string;
  email?: string;
  alertPreferences?: {
    emailEnabled?: boolean;
    notifyOnDown?: boolean;
    notifyOnRecovery?: boolean;
    alertEmail?: string | null;
  };
}): Promise<PublicUser> {
  const update: Record<string, unknown> = {};
  if (input.name !== undefined) update.name = input.name;
  if (input.email !== undefined) {
    const conflict = await UserModel.findOne({ email: input.email, _id: { $ne: userId } }).select('_id');
    if (conflict) {
      throw new AppError(409, 'An account with this email already exists', 'EMAIL_IN_USE');
    }
    update.email = input.email;
  }
  if (input.alertPreferences) {
    for (const [key, value] of Object.entries(input.alertPreferences)) {
      if (value !== undefined) update[`alertPreferences.${key}`] = value;
    }
  }

  const user = await UserModel.findByIdAndUpdate(
    userId,
    { $set: update },
    { returnDocument: 'after', runValidators: true },
  );
  if (!user) throw new AppError(404, 'User not found', 'USER_NOT_FOUND');
  return toPublicUser(user);
}

export async function changePassword(userId: string, input: ChangePasswordInput): Promise<AuthResult> {
  const user = await UserModel.findById(userId).select('+passwordHash');
  if (!user) throw new AppError(404, 'User not found', 'USER_NOT_FOUND');

  const matches = await bcrypt.compare(input.currentPassword, user.passwordHash);
  if (!matches) {
    throw new AppError(401, 'Current password is incorrect', 'INVALID_PASSWORD');
  }

  user.passwordHash = await bcrypt.hash(input.newPassword, PASSWORD_SALT_ROUNDS);
  // Invalidate every existing access/refresh token across all devices.
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  const jti = crypto.randomUUID();
  user.sessions.splice(0, user.sessions.length);
  user.sessions.push({ jti, createdAt: new Date(), expiresAt: refreshSessionExpiry() });
  await user.save();

  return { user: toPublicUser(user), tokens: issueTokens(user, jti) };
}
