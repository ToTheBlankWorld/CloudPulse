/**
 * Seeds a local or demo CloudPulse account.
 *
 * Usage (from the repository root):
 *   npm run seed
 *   SEED_EMAIL=you@example.com SEED_PASSWORD=your-password npm run seed
 *   SEED_EXAMPLES=true npm run seed
 *
 * Reads MONGODB_URI (and the other server settings) from the same `.env` files as the API.
 * The script never prints the database URI or the password when SEED_PASSWORD was supplied.
 * When SEED_PASSWORD is omitted a fresh random password is generated and shown once.
 *
 * Re-running updates the existing account's name and password and revokes its sessions,
 * so it is safe to use as a password reset for the demo user. Example services are only
 * inserted if the user does not already own a service with the same name.
 */
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env.js';
import { PASSWORD_SALT_ROUNDS, UserModel } from '../modules/auth/user.model.js';
import { registerSchema, emailSchema } from '../modules/auth/auth.validators.js';
import { ServiceModel } from '../modules/services/service.model.js';
import { createService } from '../modules/services/service.service.js';
import { createServiceSchema } from '../modules/services/service.validators.js';

const seedEnvSchema = z.object({
  SEED_NAME: z.string().trim().min(2).max(80).default('Demo Operator'),
  SEED_EMAIL: emailSchema.default('demo@cloudpulse.dev'),
  SEED_PASSWORD: z.string().optional(),
  SEED_EXAMPLES: z
    .string()
    .optional()
    .transform((value) => ['true', '1', 'yes'].includes((value ?? '').trim().toLowerCase()))
    .pipe(z.boolean()),
});

const EXAMPLE_SERVICES = [
  {
    name: 'Example Website',
    url: 'https://example.com',
    intervalSec: 300,
    timeoutMs: 10000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
  },
  {
    name: 'Example Documentation',
    url: 'https://www.wikipedia.org',
    intervalSec: 300,
    timeoutMs: 10000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
  },
  {
    name: 'Example API status',
    url: 'https://httpbin.org/status/200',
    intervalSec: 300,
    timeoutMs: 10000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
  },
] as const;

function generatePassword(): string {
  return `CloudPulse-${crypto.randomBytes(6).toString('hex')}1`;
}

async function main(): Promise<void> {
  const parsed = seedEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid seed environment: ${issues}`);
  }

  const generatedPassword = parsed.data.SEED_PASSWORD ? null : generatePassword();
  const password = parsed.data.SEED_PASSWORD ?? generatedPassword!;
  const account = registerSchema.parse({
    name: parsed.data.SEED_NAME,
    email: parsed.data.SEED_EMAIL,
    password,
  });

  await mongoose.connect(env.mongodbUri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });

  try {
    const passwordHash = await bcrypt.hash(account.password, PASSWORD_SALT_ROUNDS);
    let user = await UserModel.findOne({ email: account.email }).select('+passwordHash');
    let action: 'created' | 'updated' = 'created';

    if (user) {
      action = 'updated';
      user.name = account.name;
      user.passwordHash = passwordHash;
      // Revoke every existing session so a reset demo password cannot be bypassed by old tokens.
      user.tokenVersion = (user.tokenVersion ?? 0) + 1;
      user.sessions.splice(0, user.sessions.length);
      await user.save();
    } else {
      user = await UserModel.create({
        name: account.name,
        email: account.email,
        passwordHash,
      });
    }

    const ownerId = String(user._id);
    let createdExamples = 0;
    let skippedExamples = 0;

    if (parsed.data.SEED_EXAMPLES) {
      for (const candidate of EXAMPLE_SERVICES) {
        const input = createServiceSchema.parse(candidate);
        const exists = await ServiceModel.exists({ owner: user._id, name: input.name });
        if (exists) {
          skippedExamples += 1;
          continue;
        }
        await createService(ownerId, input);
        createdExamples += 1;
      }
    }

    console.log(`CloudPulse seed complete (database: ${mongoose.connection.name}).`);
    console.log(`  Account ${action}: ${account.email}`);
    console.log(`  Name: ${account.name}`);
    if (generatedPassword) {
      console.log(`  Password: ${generatedPassword}`);
      console.log('  (generated once for this run — sign in and change it in User settings)');
    } else {
      console.log('  Password: taken from SEED_PASSWORD (not printed)');
    }
    if (parsed.data.SEED_EXAMPLES) {
      console.log(
        `  Example services: ${createdExamples} created, ${skippedExamples} already present`,
      );
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  // Only the message is printed: it never contains the connection string or password values.
  console.error(`Seed failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
