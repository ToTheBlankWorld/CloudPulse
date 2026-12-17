import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const PASSWORD_SALT_ROUNDS = 10;
export const MAX_ACTIVE_SESSIONS = 10;

const sessionSchema = new Schema(
  {
    jti: { type: String, required: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    expiresAt: { type: Date, required: true },
  },
  { _id: false },
);

const alertPreferencesSchema = new Schema(
  {
    emailEnabled: { type: Boolean, default: true },
    notifyOnDown: { type: Boolean, default: true },
    notifyOnRecovery: { type: Boolean, default: true },
    alertEmail: { type: String, default: null, lowercase: true, trim: true },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    tokenVersion: { type: Number, default: 0 },
    sessions: { type: [sessionSchema], default: [] },
    alertPreferences: {
      type: alertPreferencesSchema,
      default: () => ({
        emailEnabled: true,
        notifyOnDown: true,
        notifyOnRecovery: true,
        alertEmail: null,
      }),
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type User = InferSchemaType<typeof userSchema>;
export type UserDocument = HydratedDocument<User>;

export const UserModel = model<User>('User', userSchema);

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  alertPreferences: {
    emailEnabled: boolean;
    notifyOnDown: boolean;
    notifyOnRecovery: boolean;
    alertEmail: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export function toPublicUser(user: UserDocument): PublicUser {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role ?? 'user',
    alertPreferences: {
      emailEnabled: user.alertPreferences?.emailEnabled ?? true,
      notifyOnDown: user.alertPreferences?.notifyOnDown ?? true,
      notifyOnRecovery: user.alertPreferences?.notifyOnRecovery ?? true,
      alertEmail: user.alertPreferences?.alertEmail ?? null,
    },
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
