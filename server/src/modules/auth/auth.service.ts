import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { getOtpEmailSender, type EmailMessage } from '../alerts/email.sender.js';
import {
  MAX_ACTIVE_SESSIONS,
  PASSWORD_SALT_ROUNDS,
  UserModel,
  toPublicUser,
  type PublicUser,
  type UserDocument,
} from './user.model.js';
import {
  PENDING_SIGNUP_MAX_ATTEMPTS,
  PENDING_SIGNUP_RESEND_COOLDOWN_MS,
  PENDING_SIGNUP_TTL_MS,
  PendingSignupModel,
  type PendingSignupDocument,
} from './pending-signup.model.js';
import {
  refreshSessionExpiry,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from './auth.tokens.js';
import type {
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
  VerifyRegistrationInput,
} from './auth.validators.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult {
  user: PublicUser;
  tokens: AuthTokens;
}

export interface RegistrationStartResult {
  verificationRequired: true;
  email: string;
  expiresAt: string;
  resendAvailableAt: string;
}

// Cost-matched dummy hash used to keep login timing similar for unknown accounts.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('cloudpulse-timing-equalizer-1', PASSWORD_SALT_ROUNDS);

function generateSignupOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

function hashSignupOtp(email: string, otp: string): string {
  return crypto
    .createHmac('sha256', env.jwtAccessSecret)
    .update(`cloudpulse-signup-otp:${email}:${otp}`)
    .digest('hex');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function composeSignupOtpEmail(input: {
  to: string;
  name: string;
  otp: string;
  expiresInMinutes: number;
}): EmailMessage {
  const subject = 'Your CloudPulse verification code';
  const greeting = input.name.trim() || 'there';
  const text = [
    `Hi ${greeting},`,
    '',
    'Use this code to verify your email and finish creating your CloudPulse account:',
    '',
    `Verification code: ${input.otp}`,
    '',
    `This code expires in ${input.expiresInMinutes} minutes and can only be used once.`,
    "If you didn't try to create a CloudPulse account, you can safely ignore this email.",
  ].join('\n');
  const html = [
    '<div style="background:#f1f5f9;padding:24px 12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">',
    '<div style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background:#0f172a;">',
    '<div style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#94a3b8;font-weight:600;">CloudPulse</div>',
    '<div style="margin-top:3px;font-size:11px;color:#cbd5e1;">Account verification</div>',
    '</div>',
    '<div style="padding:24px;">',
    `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#0f172a;">Hi ${escapeHtml(greeting)},</p>`,
    '<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#0f172a;">Use this code to verify your email and finish creating your CloudPulse account:</p>',
    `<div style="margin:0 0 16px;padding:14px 16px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;font-family:Consolas,Menlo,monospace;font-size:28px;letter-spacing:0.3em;font-weight:700;color:#0f172a;text-align:center;">${escapeHtml(input.otp)}</div>`,
    `<p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#475569;">This code expires in ${input.expiresInMinutes} minutes and can only be used once.</p>`,
    '<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">If you didn\'t try to create a CloudPulse account, you can safely ignore this email.</p>',
    '</div></div></div>',
  ].join('');
  return {
    to: input.to,
    subject,
    text,
    html,
    idempotencyKey: `cloudpulse-signup-otp-${crypto.randomUUID()}`,
  };
}

function invalidOtpError(): AppError {
  return new AppError(
    400,
    'This verification code is invalid or has expired. Request a new code.',
    'OTP_INVALID',
  );
}

async function sendSignupOtpEmail(input: {
  to: string;
  name: string;
  otp: string;
}): Promise<boolean> {
  const sender = getOtpEmailSender();
  if (!sender.configured) {
    logger.warn(
      { provider: sender.provider, reason: sender.skipReason },
      'Signup verification email unavailable: AgentMail is not configured',
    );
    return false;
  }
  try {
    const result = await sender.send(
      composeSignupOtpEmail({
        to: input.to,
        name: input.name,
        otp: input.otp,
        expiresInMinutes: Math.round(PENDING_SIGNUP_TTL_MS / 60_000),
      }),
    );
    if (result.status !== 'accepted') {
      logger.warn(
        { provider: result.provider, errorCode: result.errorCode ?? 'UNKNOWN' },
        'Signup verification email was not accepted by the provider',
      );
      return false;
    }
    return true;
  } catch (error) {
    logger.warn(
      { provider: sender.provider, errorType: error instanceof Error ? error.name : 'unknown' },
      'Unexpected signup verification email error',
    );
    return false;
  }
}

function issueTokens(user: UserDocument, jti: string): AuthTokens {
  return {
    accessToken: signAccessToken(String(user._id), user.tokenVersion ?? 0),
    refreshToken: signRefreshToken(String(user._id), user.tokenVersion ?? 0, jti),
  };
}

function addSession(user: UserDocument): string {
  const now = new Date();
  const jti = crypto.randomUUID();
  // Drop expired sessions, then keep the newest existing sessions so the new session fits the cap.
  const active = user.sessions.filter((session) => session.expiresAt.getTime() > now.getTime());
  active.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const kept = active.slice(0, MAX_ACTIVE_SESSIONS - 1);
  user.sessions.splice(0, user.sessions.length);
  for (const session of kept) user.sessions.push(session);
  user.sessions.push({ jti, createdAt: now, expiresAt: refreshSessionExpiry() });
  return jti;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

/**
 * Starts account registration by emailing a one-time code. The User document is not created
 * here; it is only created after `verifyRegistration` accepts the code.
 */
export async function register(input: RegisterInput): Promise<RegistrationStartResult> {
  const existing = await UserModel.exists({ email: input.email });
  if (existing) {
    throw new AppError(409, 'An account with this email already exists', 'EMAIL_IN_USE');
  }

  const sender = getOtpEmailSender();
  if (!sender.configured) {
    logger.warn(
      { provider: sender.provider, reason: sender.skipReason },
      'Registration rejected: AgentMail is not configured for verification email',
    );
    throw new AppError(
      503,
      'Email verification is temporarily unavailable. Please try again later.',
      'EMAIL_UNAVAILABLE',
    );
  }

  const now = new Date();
  const existingPending = await PendingSignupModel.findOne({ email: input.email });
  if (existingPending && existingPending.expiresAt.getTime() > now.getTime()) {
    const elapsedMs = now.getTime() - existingPending.lastSentAt.getTime();
    if (elapsedMs < PENDING_SIGNUP_RESEND_COOLDOWN_MS) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((PENDING_SIGNUP_RESEND_COOLDOWN_MS - elapsedMs) / 1000),
      );
      throw new AppError(
        429,
        `Please wait ${retryAfterSeconds} seconds before requesting a new verification code.`,
        'OTP_COOLDOWN',
        { retryAfterSeconds },
      );
    }
  }

  const otp = generateSignupOtp();
  const otpHash = hashSignupOtp(input.email, otp);
  const passwordHash = await bcrypt.hash(input.password, PASSWORD_SALT_ROUNDS);
  const expiresAt = new Date(now.getTime() + PENDING_SIGNUP_TTL_MS);
  const resendAvailableAt = new Date(now.getTime() + PENDING_SIGNUP_RESEND_COOLDOWN_MS);

  let pending: PendingSignupDocument | null;
  try {
    pending = await PendingSignupModel.findOneAndUpdate(
      { email: input.email },
      {
        $set: {
          name: input.name,
          email: input.email,
          passwordHash,
          otpHash,
          attempts: 0,
          expiresAt,
          lastSentAt: now,
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        runValidators: true,
        setDefaultsOnInsert: true,
      },
    );
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(
        429,
        'A verification code was just sent. Please wait before requesting another code.',
        'OTP_COOLDOWN',
        { retryAfterSeconds: Math.ceil(PENDING_SIGNUP_RESEND_COOLDOWN_MS / 1000) },
      );
    }
    throw error;
  }
  if (!pending) {
    throw new AppError(500, 'Unable to start verification', 'REGISTRATION_FAILED');
  }

  const delivered = await sendSignupOtpEmail({
    to: pending.email,
    name: pending.name,
    otp,
  });
  if (!delivered) {
    // Only remove the pending record if it still belongs to this attempt.
    await PendingSignupModel.deleteOne({ _id: pending._id, otpHash });
    throw new AppError(
      503,
      'We could not send the verification email right now. Please try again shortly.',
      'EMAIL_DELIVERY_FAILED',
    );
  }

  return {
    verificationRequired: true,
    email: pending.email,
    expiresAt: pending.expiresAt.toISOString(),
    resendAvailableAt: resendAvailableAt.toISOString(),
  };
}

/**
 * Completes registration after the emailed OTP is verified. Only this path creates the
 * User document and issues a session.
 */
export async function verifyRegistration(input: VerifyRegistrationInput): Promise<AuthResult> {
  const pending = await PendingSignupModel.findOne({ email: input.email });
  if (!pending) throw invalidOtpError();

  const now = new Date();
  if (pending.expiresAt.getTime() <= now.getTime()) {
    await PendingSignupModel.deleteOne({ _id: pending._id });
    throw invalidOtpError();
  }
  if (pending.attempts >= PENDING_SIGNUP_MAX_ATTEMPTS) {
    // Keep the pending row until it expires or the cooldown elapses so the
    // resend cooldown cannot be bypassed by exhausting attempts; register()
    // will replace it with a fresh code and reset the attempt counter.
    throw new AppError(
      429,
      'Too many incorrect verification attempts. Request a new code.',
      'OTP_TOO_MANY_ATTEMPTS',
    );
  }

  const actualHash = hashSignupOtp(input.email, input.otp);
  const expectedBuffer = Buffer.from(pending.otpHash, 'hex');
  const actualBuffer = Buffer.from(actualHash, 'hex');
  const matches =
    expectedBuffer.length === actualBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, actualBuffer);

  if (!matches) {
    const updated = await PendingSignupModel.findOneAndUpdate(
      {
        _id: pending._id,
        otpHash: pending.otpHash,
        attempts: { $lt: PENDING_SIGNUP_MAX_ATTEMPTS },
        expiresAt: { $gt: now },
      },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    );
    if (!updated) throw invalidOtpError();
    const attemptsRemaining = Math.max(
      0,
      PENDING_SIGNUP_MAX_ATTEMPTS - (updated.attempts ?? pending.attempts + 1),
    );
    if (attemptsRemaining <= 0) {
      throw new AppError(
        429,
        'Too many incorrect verification attempts. Request a new code.',
        'OTP_TOO_MANY_ATTEMPTS',
      );
    }
    throw new AppError(
      400,
      `Incorrect verification code. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining.`,
      'OTP_INVALID',
      { attemptsRemaining },
    );
  }

  // Atomically consume the pending signup so a code can only be used once, even under races.
  const claimed = await PendingSignupModel.findOneAndDelete({
    _id: pending._id,
    otpHash: pending.otpHash,
    attempts: { $lt: PENDING_SIGNUP_MAX_ATTEMPTS },
    expiresAt: { $gt: new Date() },
  });
  if (!claimed) throw invalidOtpError();

  const existingUser = await UserModel.exists({ email: claimed.email });
  if (existingUser) {
    throw new AppError(409, 'An account with this email already exists', 'EMAIL_IN_USE');
  }

  const jti = crypto.randomUUID();
  let user: UserDocument;
  try {
    user = await UserModel.create({
      name: claimed.name,
      email: claimed.email,
      passwordHash: claimed.passwordHash,
      sessions: [{ jti, createdAt: new Date(), expiresAt: refreshSessionExpiry() }],
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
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
