import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarDays,
  KeyRound,
  LoaderCircle,
  Mail,
  Save,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { FieldError, FormError } from '@/components/shared/form-status';
import { PasswordInput } from '@/features/auth/PasswordInput';
import { useAuth } from '@/features/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatDateTime } from '@/lib/format';
import { isApiError } from '@/services/api';
import { usersApi } from '@/services/users';
import type { User } from '@/types/api';

const profileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters'),
  email: z.string().trim().min(1, 'Email is required').pipe(z.email('Enter a valid email address')),
});

type ProfileValues = z.infer<typeof profileSchema>;

function ProfileCard() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: { name: user?.name ?? '', email: user?.email ?? '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const updated: User = await usersApi.updateProfile({
        name: values.name,
        email: values.email,
      });
      queryClient.setQueryData(['auth', 'me'], updated);
      reset({ name: updated.name, email: updated.email });
      toast.success('Profile updated');
    } catch (error) {
      if (isApiError(error)) {
        if (error.details?.length) {
          for (const issue of error.details) {
            if (issue.path === 'name' || issue.path === 'email') {
              setError(issue.path, { message: issue.message });
            }
          }
        }
        if (error.code === 'EMAIL_IN_USE') {
          setError('email', { message: 'An account with this email already exists' });
        }
        setFormError(error.message);
      } else {
        setFormError('Unable to reach the CloudPulse API. Check your connection and try again.');
      }
    }
  });

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserRound className="size-4 text-primary" aria-hidden /> Profile
        </CardTitle>
        <CardDescription>
          Your name and sign-in email. Use this email when you sign in to CloudPulse.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={formError} />

          <div className="space-y-1.5">
            <Label htmlFor="profile-name">Full name</Label>
            <Input
              id="profile-name"
              autoComplete="name"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'profile-name-error' : undefined}
              {...register('name')}
            />
            <FieldError id="profile-name-error" message={errors.name?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="profile-email">Email address</Label>
            <Input
              id="profile-email"
              type="email"
              autoComplete="email"
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'profile-email-error' : 'profile-email-hint'}
              {...register('email')}
            />
            <FieldError id="profile-email-error" message={errors.email?.message} />
            <p id="profile-email-hint" className="text-xs leading-relaxed text-muted-foreground">
              This is also the default destination for alert emails.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!isDirty || isSubmitting}
              onClick={() => {
                setFormError(null);
                reset();
              }}
            >
              Reset
            </Button>
            <Button type="submit" size="sm" disabled={!isDirty || isSubmitting}>
              {isSubmitting ? (
                <LoaderCircle className="animate-spin" aria-hidden />
              ) : (
                <Save aria-hidden />
              )}
              {isSubmitting ? 'Saving…' : 'Save profile'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(72),
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(72, 'Password must be at most 72 characters')
      .regex(/[A-Za-z]/, 'Password must include at least one letter')
      .regex(/[0-9]/, 'Password must include at least one number'),
    confirmPassword: z.string().min(1, 'Confirm your new password'),
  })
  .refine((values) => values.newPassword === values.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((values) => values.currentPassword !== values.newPassword, {
    message: 'New password must be different from your current password',
    path: ['newPassword'],
  });

type PasswordValues = z.infer<typeof passwordSchema>;

function PasswordCard() {
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await usersApi.changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      });
      reset();
      toast.success('Password changed', {
        description: 'Other sessions were signed out and this browser received fresh credentials.',
      });
    } catch (error) {
      if (isApiError(error)) {
        if (error.code === 'INVALID_PASSWORD') {
          setError('currentPassword', { message: 'Current password is incorrect' });
        }
        if (error.details?.length) {
          for (const issue of error.details) {
            if (issue.path === 'currentPassword' || issue.path === 'newPassword') {
              setError(issue.path, { message: issue.message });
            }
          }
        }
        setFormError(error.message);
      } else {
        setFormError('Unable to reach the CloudPulse API. Check your connection and try again.');
      }
    }
  });

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-4 text-primary" aria-hidden /> Password
        </CardTitle>
        <CardDescription>
          Changing your password signs out every other session and refreshes this browser.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={formError} />

          <div className="space-y-1.5">
            <Label htmlFor="current-password">Current password</Label>
            <PasswordInput
              id="current-password"
              autoComplete="current-password"
              aria-invalid={Boolean(errors.currentPassword)}
              aria-describedby={errors.currentPassword ? 'current-password-error' : undefined}
              {...register('currentPassword')}
            />
            <FieldError id="current-password-error" message={errors.currentPassword?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-password">New password</Label>
            <PasswordInput
              id="new-password"
              autoComplete="new-password"
              aria-invalid={Boolean(errors.newPassword)}
              aria-describedby={errors.newPassword ? 'new-password-error' : 'new-password-hint'}
              {...register('newPassword')}
            />
            <FieldError id="new-password-error" message={errors.newPassword?.message} />
            <p id="new-password-hint" className="text-xs leading-relaxed text-muted-foreground">
              At least 8 characters, including a letter and a number.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirm-password">Confirm new password</Label>
            <PasswordInput
              id="confirm-password"
              autoComplete="new-password"
              aria-invalid={Boolean(errors.confirmPassword)}
              aria-describedby={errors.confirmPassword ? 'confirm-password-error' : undefined}
              {...register('confirmPassword')}
            />
            <FieldError id="confirm-password-error" message={errors.confirmPassword?.message} />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSubmitting}
              onClick={() => {
                setFormError(null);
                reset();
              }}
            >
              Clear
            </Button>
            <Button type="submit" size="sm" disabled={isSubmitting}>
              {isSubmitting ? (
                <LoaderCircle className="animate-spin" aria-hidden />
              ) : (
                <ShieldCheck aria-hidden />
              )}
              {isSubmitting ? 'Updating…' : 'Change password'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export default function UserSettingsPage() {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Account"
        title="User settings"
        description="Manage how you sign in and how CloudPulse identifies you across your workspace."
      />

      <Card className="p-4 sm:p-5">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex items-start gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted/50 text-muted-foreground">
              <Mail className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                Sign-in email
              </dt>
              <dd className="truncate text-[13px] font-medium text-foreground">{user.email}</dd>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted/50 text-muted-foreground">
              <CalendarDays className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                Member since
              </dt>
              <dd className="text-[13px] font-medium text-foreground">
                {formatDateTime(user.createdAt)}
              </dd>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted/50 text-muted-foreground">
              <ShieldCheck className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                Account role
              </dt>
              <dd className="text-[13px] font-medium capitalize text-foreground">{user.role}</dd>
            </div>
          </div>
        </dl>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ProfileCard />
        <PasswordCard />
      </div>
    </div>
  );
}
