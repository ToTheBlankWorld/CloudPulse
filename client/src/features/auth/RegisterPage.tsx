import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, LoaderCircle, MailCheck, UserPlus } from 'lucide-react';
import { AuthLayout } from '@/features/auth/AuthLayout';
import { PasswordInput } from '@/features/auth/PasswordInput';
import { useAuth } from '@/features/auth/auth-context';
import { FieldError, FormError } from '@/components/shared/form-status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isApiError } from '@/services/api';

const registerFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(80, 'Name must be at most 80 characters'),
    email: z.string().trim().min(1, 'Email is required').pipe(z.email('Enter a valid email address')),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(72, 'Password must be at most 72 characters')
      .regex(/[A-Za-z]/, 'Password must include at least one letter')
      .regex(/[0-9]/, 'Password must include at least one number'),
    confirmPassword: z.string().min(1, 'Confirm your password'),
  })
  .refine((values) => values.password === values.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

type RegisterFormValues = z.infer<typeof registerFormSchema>;

interface PendingRegistration {
  name: string;
  email: string;
  password: string;
  expiresAt: string;
  resendAvailableAt: string;
}

const CONNECTION_ERROR =
  'Unable to reach the CloudPulse API. Check your connection and try again.';

function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, totalSeconds);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function RegisterPage() {
  const { register: startRegistration, verifyRegistration } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<'details' | 'verify'>('details');
  const [pending, setPending] = useState<PendingRegistration | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const otpInputRef = useRef<HTMLInputElement>(null);

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  useEffect(() => {
    if (step !== 'verify') return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step]);

  useEffect(() => {
    if (step === 'verify') otpInputRef.current?.focus();
  }, [step]);

  const describeStartError = (error: unknown): string => {
    if (!isApiError(error)) return CONNECTION_ERROR;
    if (error.details?.length) {
      for (const issue of error.details) {
        if (issue.path === 'name' || issue.path === 'email' || issue.path === 'password') {
          setError(issue.path, { message: issue.message });
        }
      }
    }
    if (error.code === 'EMAIL_IN_USE') {
      setError('email', { message: 'An account with this email already exists' });
    }
    return error.message;
  };

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    setOtpError(null);
    try {
      const result = await startRegistration({
        name: values.name,
        email: values.email,
        password: values.password,
      });
      setPending({
        name: values.name,
        email: result.email,
        password: values.password,
        expiresAt: result.expiresAt,
        resendAvailableAt: result.resendAvailableAt,
      });
      setOtp('');
      setNow(Date.now());
      setStep('verify');
    } catch (error) {
      setFormError(describeStartError(error));
    }
  });

  const handleVerify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pending || isVerifying) return;
    setOtpError(null);

    if (!/^\d{6}$/.test(otp)) {
      setOtpError('Enter the 6-digit verification code from your email.');
      return;
    }

    setIsVerifying(true);
    try {
      await verifyRegistration({ email: pending.email, otp });
      navigate('/', { replace: true });
    } catch (error) {
      if (isApiError(error)) {
        if (error.details?.length) {
          for (const issue of error.details) {
            if (issue.path === 'otp') setOtpError(issue.message);
          }
        } else {
          setOtpError(error.message);
        }
      } else {
        setOtpError(CONNECTION_ERROR);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  const handleResend = async () => {
    if (!pending || isResending) return;
    const resendAt = Date.parse(pending.resendAvailableAt);
    if (Number.isFinite(resendAt) && Date.now() < resendAt) return;

    setOtpError(null);
    setIsResending(true);
    try {
      const result = await startRegistration({
        name: pending.name,
        email: pending.email,
        password: pending.password,
      });
      setPending((current) =>
        current
          ? {
              ...current,
              email: result.email,
              expiresAt: result.expiresAt,
              resendAvailableAt: result.resendAvailableAt,
            }
          : current,
      );
      setOtp('');
      setNow(Date.now());
    } catch (error) {
      if (isApiError(error)) {
        if (error.code === 'OTP_COOLDOWN' && typeof error.meta?.retryAfterSeconds === 'number') {
          setPending((current) =>
            current
              ? {
                  ...current,
                  resendAvailableAt: new Date(
                    Date.now() + Number(error.meta?.retryAfterSeconds) * 1000,
                  ).toISOString(),
                }
              : current,
          );
          setNow(Date.now());
        }
        if (error.code === 'EMAIL_IN_USE') {
          setOtpError('An account with this email already exists. Sign in instead.');
        } else {
          setOtpError(error.message);
        }
      } else {
        setOtpError(CONNECTION_ERROR);
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleBack = () => {
    if (pending) {
      reset({
        name: pending.name,
        email: pending.email,
        password: pending.password,
        confirmPassword: pending.password,
      });
    }
    setStep('details');
    setOtp('');
    setOtpError(null);
    setFormError(null);
  };

  if (step === 'verify' && pending) {
    const resendAvailableMs = Date.parse(pending.resendAvailableAt);
    const expiresAtMs = Date.parse(pending.expiresAt);
    const resendSeconds = Number.isFinite(resendAvailableMs)
      ? Math.max(0, Math.ceil((resendAvailableMs - now) / 1000))
      : 0;
    const expiresInSeconds = Number.isFinite(expiresAtMs)
      ? Math.max(0, Math.ceil((expiresAtMs - now) / 1000))
      : 0;
    const isExpired = expiresInSeconds <= 0;
    const canResend = resendSeconds <= 0 && !isResending;

    return (
      <AuthLayout
        title="Verify your email address"
        subtitle={`Enter the 6-digit code we sent to ${pending.email} to finish creating your account.`}
        footer={
          <p>
            Wrong email?{' '}
            <button
              type="button"
              onClick={handleBack}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Use a different email
            </button>
          </p>
        }
      >
        <form onSubmit={handleVerify} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="otp">Verification code</Label>
            <Input
              ref={otpInputRef}
              id="otp"
              name="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="000000"
              value={otp}
              onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
              aria-invalid={Boolean(otpError)}
              aria-describedby={otpError ? 'otp-error' : 'otp-hint'}
              className="text-center font-mono text-lg tracking-[0.35em]"
            />
            {otpError ? (
              <FieldError id="otp-error" message={otpError} />
            ) : (
              <p id="otp-hint" className="text-xs text-muted-foreground">
                {isExpired
                  ? 'This code has expired. Request a new code to continue.'
                  : `The code expires in ${formatCountdown(expiresInSeconds)}. Check your spam folder if it does not arrive.`}
              </p>
            )}
          </div>

          <Button type="submit" className="h-10 w-full" disabled={isVerifying || isExpired}>
            {isVerifying ? (
              <>
                <LoaderCircle className="animate-spin" aria-hidden /> Verifying…
              </>
            ) : (
              <>
                <MailCheck aria-hidden /> Verify and create account
              </>
            )}
          </Button>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2"
              onClick={handleBack}
              disabled={isVerifying || isResending}
            >
              <ArrowLeft aria-hidden /> Back
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleResend()}
              disabled={!canResend || isVerifying}
            >
              {isResending ? (
                <>
                  <LoaderCircle className="animate-spin" aria-hidden /> Sending…
                </>
              ) : resendSeconds > 0 ? (
                `Resend code in ${resendSeconds}s`
              ) : isExpired ? (
                'Send a new code'
              ) : (
                'Resend code'
              )}
            </Button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your CloudPulse account"
      subtitle="Start monitoring your services in under a minute."
      footer={
        <p>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <FormError message={formError} />

        <div className="space-y-1.5">
          <Label htmlFor="name">Full name</Label>
          <Input
            id="name"
            autoComplete="name"
            placeholder="Alex Morgan"
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'name-error' : undefined}
            {...register('name')}
          />
          <FieldError id="name-error" message={errors.name?.message} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email">Email address</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'email-error' : undefined}
            {...register('email')}
          />
          <FieldError id="email-error" message={errors.email?.message} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            aria-invalid={Boolean(errors.password)}
            aria-describedby={errors.password ? 'password-error' : 'password-hint'}
            {...register('password')}
          />
          {errors.password ? (
            <FieldError id="password-error" message={errors.password.message} />
          ) : (
            <p id="password-hint" className="text-xs text-muted-foreground">
              At least 8 characters, including a letter and a number.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="confirmPassword">Confirm password</Label>
          <PasswordInput
            id="confirmPassword"
            autoComplete="new-password"
            placeholder="Repeat your password"
            aria-invalid={Boolean(errors.confirmPassword)}
            aria-describedby={errors.confirmPassword ? 'confirm-password-error' : undefined}
            {...register('confirmPassword')}
          />
          <FieldError id="confirm-password-error" message={errors.confirmPassword?.message} />
        </div>

        <Button type="submit" className="h-10 w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <LoaderCircle className="animate-spin" aria-hidden /> Sending verification code…
            </>
          ) : (
            <>
              <UserPlus aria-hidden /> Create account
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
