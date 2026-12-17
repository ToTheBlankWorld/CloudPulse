import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellRing, Info, LoaderCircle, Mail, RotateCcw, Save } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { FieldError, FormError } from '@/components/shared/form-status';
import { useAuth } from '@/features/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { getErrorMessage } from '@/lib/errors';
import { usersApi } from '@/services/users';
import type { User, UserAlertPreferences } from '@/types/api';

const alertFormSchema = z.object({
  emailEnabled: z.boolean(),
  notifyOnDown: z.boolean(),
  notifyOnRecovery: z.boolean(),
  alertEmail: z
    .string()
    .trim()
    .max(254, 'Email address is too long')
    .refine(
      (value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
      'Enter a valid email address',
    ),
});

type AlertFormValues = z.infer<typeof alertFormSchema>;

function toFormValues(preferences: UserAlertPreferences): AlertFormValues {
  return {
    emailEnabled: preferences.emailEnabled,
    notifyOnDown: preferences.notifyOnDown,
    notifyOnRecovery: preferences.notifyOnRecovery,
    alertEmail: preferences.alertEmail ?? '',
  };
}

function SwitchRow({
  id,
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3.5">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-[13px] font-medium text-foreground">
          {title}
        </Label>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className="mt-0.5"
      />
    </div>
  );
}

export default function AlertSettingsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    control,
    reset,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<AlertFormValues>({
    resolver: zodResolver(alertFormSchema),
    defaultValues: user
      ? toFormValues(user.alertPreferences)
      : { emailEnabled: true, notifyOnDown: true, notifyOnRecovery: true, alertEmail: '' },
  });

  const emailEnabled = useWatch({ control, name: 'emailEnabled' });
  const alertEmailValue = useWatch({ control, name: 'alertEmail' });
  const effectiveAddress = alertEmailValue.trim() || user?.email || '—';

  const mutation = useMutation({
    mutationFn: (values: AlertFormValues) =>
      usersApi.updateProfile({
        alertPreferences: {
          emailEnabled: values.emailEnabled,
          notifyOnDown: values.notifyOnDown,
          notifyOnRecovery: values.notifyOnRecovery,
          alertEmail: values.alertEmail.trim() === '' ? null : values.alertEmail.trim(),
        },
      }),
    onSuccess: (updated: User) => {
      queryClient.setQueryData(['auth', 'me'], updated);
      reset(toFormValues(updated.alertPreferences));
      toast.success('Alert preferences saved');
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await mutation.mutateAsync(values);
    } catch (error) {
      setFormError(getErrorMessage(error, 'Unable to save your preferences. Try again.'));
    }
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Account"
        title="Alert settings"
        description="Choose which service events should reach your inbox. Preferences are stored on your CloudPulse account."
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <Card>
          <CardHeader>
            <CardTitle>Email notifications</CardTitle>
            <CardDescription>
              Applies to every service you monitor. Incidents are always recorded, even when email
              alerts are off.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={onSubmit} noValidate className="space-y-4">
              <FormError message={formError} />

              <Controller
                control={control}
                name="emailEnabled"
                render={({ field }) => (
                  <SwitchRow
                    id="alerts-email-enabled"
                    title="Email alerts"
                    description="Master switch for outbound email about your monitored services."
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                )}
              />

              <Controller
                control={control}
                name="notifyOnDown"
                render={({ field }) => (
                  <SwitchRow
                    id="alerts-notify-down"
                    title="When a service goes down"
                    description="Send an email when a failing check opens an incident."
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={!emailEnabled}
                  />
                )}
              />

              <Controller
                control={control}
                name="notifyOnRecovery"
                render={({ field }) => (
                  <SwitchRow
                    id="alerts-notify-recovery"
                    title="When a service recovers"
                    description="Send an email when an incident resolves automatically after checks succeed again."
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={!emailEnabled}
                  />
                )}
              />

              <div className="space-y-1.5">
                <Label htmlFor="alert-email">Delivery address (optional)</Label>
                <Input
                  id="alert-email"
                  type="email"
                  autoComplete="email"
                  placeholder={user?.email ?? 'you@company.com'}
                  aria-invalid={Boolean(errors.alertEmail)}
                  aria-describedby={errors.alertEmail ? 'alert-email-error' : 'alert-email-hint'}
                  {...register('alertEmail')}
                />
                <FieldError id="alert-email-error" message={errors.alertEmail?.message} />
                <p id="alert-email-hint" className="text-xs leading-relaxed text-muted-foreground">
                  Leave blank to send alerts to your account email.{' '}
                  <span className="text-foreground">Currently delivering to {effectiveAddress}.</span>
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
                  <RotateCcw aria-hidden /> Discard changes
                </Button>
                <Button type="submit" size="sm" disabled={!isDirty || isSubmitting}>
                  {isSubmitting ? (
                    <LoaderCircle className="animate-spin" aria-hidden />
                  ) : (
                    <Save aria-hidden />
                  )}
                  {isSubmitting ? 'Saving…' : 'Save preferences'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Mail className="size-4 text-primary" aria-hidden /> Delivery status
              </CardTitle>
              <CardDescription>What happens to an alert after an incident opens.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-2 text-[13px] leading-relaxed text-muted-foreground">
              <p>
                CloudPulse records every incident immediately. Email delivery is an additional
                notification on top of the incident timeline — it never gates monitoring.
              </p>
              <p className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <Info className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                <span>
                  Outbound email requires SMTP configuration on the CloudPulse server. When SMTP is
                  not configured, alerts are recorded as skipped instead of pretending to be
                  delivered.
                </span>
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BellRing className="size-4 text-primary" aria-hidden /> Events that alert
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 pt-1 text-[13px] leading-relaxed text-muted-foreground">
              <p>
                <span className="font-medium text-foreground">Down:</span> a check fails or times out
                and a new incident opens for the service.
              </p>
              <p>
                <span className="font-medium text-foreground">Recovery:</span> a later check succeeds
                and the active incident resolves automatically.
              </p>
              <p>
                Repeated failures while an incident is already active increase its failure count and
                do not send duplicate emails.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
