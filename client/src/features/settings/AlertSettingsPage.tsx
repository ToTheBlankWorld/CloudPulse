import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BellRing,
  CircleCheck,
  CircleSlash,
  History,
  Info,
  LoaderCircle,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
} from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { AlertStatusBadge, ALERT_TYPE_LABELS } from '@/components/shared/status-badge';
import { FieldError, FormError } from '@/components/shared/form-status';
import { useAuth } from '@/features/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { HOSTED_ALERT_OUTBOX_NOTICE, formatDateTime, formatRelativeTime } from '@/lib/format';
import { getErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { alertsApi } from '@/services/alerts';
import { usersApi } from '@/services/users';
import type { AlertRecord, User, UserAlertPreferences } from '@/types/api';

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

function DeliveryCard({ effectiveAddress }: { effectiveAddress: string }) {
  const queryClient = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ['alerts', 'delivery-status'],
    queryFn: () => alertsApi.deliveryStatus(),
    staleTime: 30_000,
  });

  const testMutation = useMutation({
    mutationFn: () => alertsApi.sendTest(),
    onSuccess: (alert: AlertRecord) => {
      void queryClient.invalidateQueries({ queryKey: ['alerts'] });
      const description = alert.detail ?? undefined;
      if (alert.status === 'accepted') {
        toast.success(`Test email accepted by AgentMail for ${alert.recipient}`, {
          description:
            description ??
            'AgentMail accepted the message for delivery. Inbox delivery is not yet confirmed.',
        });
      } else if (alert.status === 'delivered') {
        toast.success(`Test email delivered to ${alert.recipient}`, { description });
      } else if (alert.status === 'queued') {
        toast.warning('Test email is still queued for AgentMail', { description });
      } else if (alert.status === 'skipped') {
        toast.warning('Test alert recorded as skipped', { description });
      } else {
        toast.error('Test email could not be delivered', { description });
      }
    },
    onError: (error) => {
      toast.error('Could not request a test email', {
        description: getErrorMessage(error, 'Unable to reach the CloudPulse API. Try again.'),
      });
    },
  });

  const delivery = statusQuery.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="size-4 text-primary" aria-hidden /> Email delivery
        </CardTitle>
        <CardDescription>Whether outbound email is available on the server right now.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-2 text-[13px] leading-relaxed">
        {statusQuery.isPending ? (
          <div className="space-y-2" aria-hidden>
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        ) : statusQuery.isError ? (
          <div role="alert" className="space-y-2 text-xs text-muted-foreground">
            <p>{getErrorMessage(statusQuery.error, 'Unable to check email delivery status.')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void statusQuery.refetch()}
              disabled={statusQuery.isFetching}
            >
              <RefreshCw className={cn(statusQuery.isFetching && 'animate-spin')} aria-hidden />
              Retry
            </Button>
          </div>
        ) : delivery ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {delivery.configured ? (
                <Badge variant="operational">
                  <CircleCheck aria-hidden /> AgentMail ready
                </Badge>
              ) : (
                <Badge variant="paused">
                  <CircleSlash aria-hidden /> Not configured
                </Badge>
              )}
              <span className="text-xs text-muted-foreground">
                Provider: {delivery.provider === 'agentmail' ? 'AgentMail' : 'none'}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {delivery.configured
                ? 'Incident and recovery emails are sent through AgentMail configured on the CloudPulse API. Provider acceptance means AgentMail accepted the message; inbox delivery is only confirmed by provider delivery evidence.'
                : (delivery.skipReason ??
                  'Email delivery is unavailable on the server. Alerts are recorded as skipped instead of pretending to be sent.')}
            </p>
            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {HOSTED_ALERT_OUTBOX_NOTICE}
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Test emails go to{' '}
              <span className="font-medium text-foreground">{effectiveAddress}</span> and are
              recorded in the delivery log below.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => testMutation.mutate()}
              disabled={testMutation.isPending}
            >
              {testMutation.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden />
              ) : (
                <Send aria-hidden />
              )}
              {testMutation.isPending ? 'Sending…' : 'Send test email'}
            </Button>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function AlertDeliveryLog() {
  const [page, setPage] = useState(1);

  const alertsQuery = useQuery({
    queryKey: ['alerts', 'log', page],
    queryFn: () => alertsApi.list({ page, limit: 8 }),
    placeholderData: keepPreviousData,
  });

  const data = alertsQuery.data;
  const alerts = data?.items ?? [];

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2">
            <History className="size-4 text-primary" aria-hidden /> Alert delivery log
          </CardTitle>
          <CardDescription>
            Every incident and test alert with its actual delivery outcome. Queued means waiting
            for AgentMail; Accepted means AgentMail accepted the message but inbox delivery is not
            yet confirmed; Delivered requires provider delivery evidence; Failed means the message
            was rejected or the request failed; Skipped means no email was sent because delivery is
            not configured or disabled on the server.
          </CardDescription>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-1 -mt-1"
          onClick={() => void alertsQuery.refetch()}
          disabled={alertsQuery.isFetching}
        >
          <RefreshCw className={cn(alertsQuery.isFetching && 'animate-spin')} aria-hidden />
          Refresh
        </Button>
      </CardHeader>

      <div className="mt-4">
        {alertsQuery.isError ? (
          <ErrorState
            compact
            title="Could not load the alert delivery log"
            message={getErrorMessage(alertsQuery.error, 'Unable to reach the API.')}
            onRetry={() => void alertsQuery.refetch()}
            retrying={alertsQuery.isFetching}
          />
        ) : alertsQuery.isPending ? (
          <div className="space-y-2.5 p-4" aria-hidden>
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-11 w-full" />
            ))}
          </div>
        ) : alerts.length === 0 ? (
          <EmptyState
            compact
            icon={BellRing}
            title="No alerts recorded yet"
            description="When a monitored service goes down, recovers, or you send a test email, the delivery outcome appears here."
          />
        ) : (
          <div
            className={cn(
              'overflow-x-auto transition-opacity',
              alertsQuery.isFetching && 'opacity-70',
            )}
          >
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Type</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead className="text-right">Recorded</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {alerts.map((alert) => (
                  <TableRow key={alert.id}>
                    <TableCell>
                      <span className="text-[13px] font-medium text-foreground">
                        {ALERT_TYPE_LABELS[alert.type]}
                      </span>
                      <span
                        className="block max-w-[200px] truncate text-[11px] text-muted-foreground"
                        title={alert.subject}
                      >
                        {alert.subject}
                      </span>
                    </TableCell>
                    <TableCell>
                      {alert.serviceId && alert.serviceName ? (
                        <Link
                          to={`/services/${alert.serviceId}`}
                          className="text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                        >
                          {alert.serviceName}
                        </Link>
                      ) : (
                        <span className="text-[13px] text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span
                        className="block max-w-[190px] truncate font-mono text-[12px] text-muted-foreground"
                        title={alert.recipient}
                      >
                        {alert.recipient}
                      </span>
                    </TableCell>
                    <TableCell>
                      <AlertStatusBadge status={alert.status} />
                      {alert.detail && (
                        <span className="mt-1 block max-w-[280px] text-[11px] leading-relaxed text-muted-foreground">
                          {alert.detail}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <span
                        className="text-[13px] text-muted-foreground"
                        title={formatDateTime(alert.createdAt)}
                      >
                        {formatRelativeTime(alert.createdAt)}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {data && alerts.length > 0 && (
        <PaginationBar
          pagination={data.pagination}
          onPageChange={setPage}
          itemLabel="alert"
          disabled={alertsQuery.isFetching}
        />
      )}
    </Card>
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
        description="Choose which service events should reach your inbox and see the real delivery outcome of every alert."
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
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
          <DeliveryCard effectiveAddress={effectiveAddress} />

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
                do not send duplicate emails. Resolving an incident manually does not send a
                recovery email.
              </p>
              <p className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <Info className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                <span>
                  Incidents are recorded immediately regardless of email configuration. When
                  AgentMail is missing, alerts are logged as skipped with the reason instead of
                  pretending to be delivered. Accepted alerts are never marked delivered without
                  provider delivery evidence.
                </span>
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      <AlertDeliveryLog />
    </div>
  );
}
