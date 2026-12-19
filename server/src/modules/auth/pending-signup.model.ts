import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** How long a signup verification code remains valid after it is sent. */
export const PENDING_SIGNUP_TTL_MS = 10 * 60 * 1000;
/** Minimum delay between verification emails for the same address. */
export const PENDING_SIGNUP_RESEND_COOLDOWN_MS = 60 * 1000;
/** Wrong-code guesses allowed before the pending signup is discarded. */
export const PENDING_SIGNUP_MAX_ATTEMPTS = 5;
export const SIGNUP_OTP_LENGTH = 6;

/**
 * A registration that has been submitted but not yet verified by email OTP.
 * No User document or session exists until verification succeeds.
 */
const pendingSignupSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, required: true },
    otpHash: { type: String, required: true },
    attempts: { type: Number, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
    lastSentAt: { type: Date, required: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// Expired pending signups are removed by MongoDB automatically. The service also checks
// expiresAt explicitly so correctness never depends on the TTL monitor's sweep timing.
pendingSignupSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type PendingSignup = InferSchemaType<typeof pendingSignupSchema>;
export type PendingSignupDocument = HydratedDocument<PendingSignup>;

export const PendingSignupModel = model<PendingSignup>('PendingSignup', pendingSignupSchema);
