import { useMemo, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LoaderCircle, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { FieldError, FormError } from '@/components/shared/form-status';
import { isApiError } from '@/services/api';
import { servicesApi, type ServiceInput } from '@/services/services';
import {
  HOSTED_SCHEDULE_NOTICE,
  INTERVAL_OPTIONS,
  SLOW_THRESHOLD_OPTIONS,
  TIMEOUT_OPTIONS,
} from '@/lib/format';
import type { Service } from '@/types/api';

const FIELD_NAMES = [
  'name',
  'url',
  'intervalSec',
  'timeoutMs',
  'slowThresholdMs',
  'monitoringEnabled',
] as const;

type FieldName = (typeof FIELD_NAMES)[number];

const formSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters'),
  url: z
    .string()
    .trim()
    .min(1, 'URL is required')
    .max(2048, 'URL must be at most 2048 characters')
    .refine((value) => {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        if (parsed.username || parsed.password) return false;
        return Boolean(parsed.hostname);
      } catch {
        return false;
      }
    }, 'Enter a valid http:// or https:// URL'),
  intervalSec: z
    .number({ error: 'Choose a check interval' })
    .int()
    .refine(
      (value) => INTERVAL_OPTIONS.some((option) => option.value === value),
      'Choose a check interval from the list',
    ),
  timeoutMs: z
    .number({ error: 'Choose a timeout' })
    .int()
    .refine(
      (value) => TIMEOUT_OPTIONS.some((option) => option.value === value),
      'Choose a timeout from the list',
    ),
  slowThresholdMs: z
    .number({ error: 'Choose a slow threshold' })
    .int()
    .refine(
      (value) => SLOW_THRESHOLD_OPTIONS.some((option) => option.value === value),
      'Choose a slow threshold from the list',
    ),
  monitoringEnabled: z.boolean(),
});

type FormValues = z.infer<typeof formSchema>;

const DEFAULT_VALUES: FormValues = {
  name: '',
  url: '',
  intervalSec: 60,
  timeoutMs: 10000,
  slowThresholdMs: 2000,
  monitoringEnabled: true,
};

function withCurrentOption<T extends number>(
  options: readonly { value: T; label: string }[],
  current: T | undefined,
): { value: number; label: string }[] {
  const base: { value: number; label: string }[] = options.map((option) => ({ ...option }));
  if (current !== undefined && !base.some((option) => option.value === current)) {
    base.push({ value: current, label: `${current} (current)` });
    base.sort((a, b) => a.value - b.value);
  }
  return base;
}

interface ServiceFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Provide a service to edit; omit to create a new one. */
  service?: Service | null;
  onSaved?: (service: Service) => void;
}

export function ServiceFormDialog({ open, onOpenChange, service, onSaved }: ServiceFormDialogProps) {
  const isEdit = Boolean(service);
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);

  // The parent remounts this dialog (via `key`) each time it opens, so these
  // initial values are always fresh for the service being created or edited.
  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: service
      ? {
          name: service.name,
          url: service.url,
          intervalSec: service.intervalSec,
          timeoutMs: service.timeoutMs,
          slowThresholdMs: service.slowThresholdMs,
          monitoringEnabled: service.monitoringEnabled,
        }
      : DEFAULT_VALUES,
  });

  const intervalOptions = useMemo(
    () => withCurrentOption(INTERVAL_OPTIONS, service?.intervalSec),
    [service?.intervalSec],
  );
  const timeoutOptions = useMemo(
    () => withCurrentOption(TIMEOUT_OPTIONS, service?.timeoutMs),
    [service?.timeoutMs],
  );
  const slowOptions = useMemo(
    () => withCurrentOption(SLOW_THRESHOLD_OPTIONS, service?.slowThresholdMs),
    [service?.slowThresholdMs],
  );

  const mutation = useMutation({
    mutationFn: (values: ServiceInput) =>
      service ? servicesApi.update(service.id, values) : servicesApi.create(values),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['services'] });
      void queryClient.invalidateQueries({ queryKey: ['service', saved.id] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success(isEdit ? 'Service updated' : 'Service added', {
        description: isEdit
          ? `${saved.name} settings were saved.`
          : `${saved.name} is queued for its first check.`,
      });
      onSaved?.(saved);
      onOpenChange(false);
    },
    onError: (error) => {
      if (isApiError(error)) {
        let mapped = false;
        for (const issue of error.details ?? []) {
          if ((FIELD_NAMES as readonly string[]).includes(issue.path)) {
            setError(issue.path as FieldName, { message: issue.message });
            mapped = true;
          }
        }
        if (!mapped) setFormError(error.message);
      } else {
        setFormError('Unable to reach the CloudPulse API. Check your connection and try again.');
      }
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    await mutation.mutateAsync(values).catch(() => undefined);
  });

  const submitting = isSubmitting || mutation.isPending;

  return (
    <Dialog open={open} onOpenChange={(next) => (submitting ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit service' : 'Add a service'}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? 'Changes to the URL or schedule apply from the next check.'
              : 'CloudPulse will start probing this endpoint on a real schedule.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={formError} />

          <div className="space-y-1.5">
            <Label htmlFor="service-name">Service name</Label>
            <Input
              id="service-name"
              placeholder="Public API"
              autoComplete="off"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'service-name-error' : undefined}
              {...register('name')}
            />
            <FieldError id="service-name-error" message={errors.name?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="service-url">Endpoint URL</Label>
            <Input
              id="service-url"
              type="url"
              inputMode="url"
              placeholder="https://api.example.com/health"
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-[13px]"
              aria-invalid={Boolean(errors.url)}
              aria-describedby={errors.url ? 'service-url-error' : 'service-url-hint'}
              {...register('url')}
            />
            {errors.url ? (
              <FieldError id="service-url-error" message={errors.url.message} />
            ) : (
              <p id="service-url-hint" className="text-xs leading-relaxed text-muted-foreground">
                Public http:// or https:// URLs only. Any 2xx or 3xx response counts as reachable.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="service-interval">Check interval</Label>
              <Controller
                control={control}
                name="intervalSec"
                render={({ field }) => (
                  <Select
                    value={String(field.value)}
                    onValueChange={(value) => field.onChange(Number(value))}
                  >
                    <SelectTrigger
                      id="service-interval"
                      aria-invalid={Boolean(errors.intervalSec)}
                      aria-describedby={errors.intervalSec ? 'service-interval-error' : undefined}
                    >
                      <SelectValue placeholder="Select interval" />
                    </SelectTrigger>
                    <SelectContent>
                      {intervalOptions.map((option) => (
                        <SelectItem key={option.value} value={String(option.value)}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError id="service-interval-error" message={errors.intervalSec?.message} />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="service-timeout">Request timeout</Label>
              <Controller
                control={control}
                name="timeoutMs"
                render={({ field }) => (
                  <Select
                    value={String(field.value)}
                    onValueChange={(value) => field.onChange(Number(value))}
                  >
                    <SelectTrigger
                      id="service-timeout"
                      aria-invalid={Boolean(errors.timeoutMs)}
                      aria-describedby={errors.timeoutMs ? 'service-timeout-error' : undefined}
                    >
                      <SelectValue placeholder="Select timeout" />
                    </SelectTrigger>
                    <SelectContent>
                      {timeoutOptions.map((option) => (
                        <SelectItem key={option.value} value={String(option.value)}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError id="service-timeout-error" message={errors.timeoutMs?.message} />
            </div>
          </div>

          <p className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
            {HOSTED_SCHEDULE_NOTICE}
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="service-slow-threshold">Slow response threshold</Label>
            <Controller
              control={control}
              name="slowThresholdMs"
              render={({ field }) => (
                <Select
                  value={String(field.value)}
                  onValueChange={(value) => field.onChange(Number(value))}
                >
                  <SelectTrigger
                    id="service-slow-threshold"
                    aria-invalid={Boolean(errors.slowThresholdMs)}
                    aria-describedby={errors.slowThresholdMs ? 'service-slow-error' : 'service-slow-hint'}
                  >
                    <SelectValue placeholder="Select threshold" />
                  </SelectTrigger>
                  <SelectContent>
                    {slowOptions.map((option) => (
                      <SelectItem key={option.value} value={String(option.value)}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            {errors.slowThresholdMs ? (
              <FieldError id="service-slow-error" message={errors.slowThresholdMs.message} />
            ) : (
              <p id="service-slow-hint" className="text-xs leading-relaxed text-muted-foreground">
                Reachable responses slower than this are marked as degraded.
              </p>
            )}
          </div>

          <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/40 px-3.5 py-3">
            <div>
              <Label htmlFor="service-enabled" className="cursor-pointer">
                Monitoring enabled
              </Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Pause to keep the service and its history without scheduling new checks.
              </p>
            </div>
            <Controller
              control={control}
              name="monitoringEnabled"
              render={({ field }) => (
                <Switch
                  id="service-enabled"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  aria-label="Monitoring enabled"
                />
              )}
            />
          </div>

          <DialogFooter className="pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <LoaderCircle className="animate-spin" aria-hidden /> Saving…
                </>
              ) : (
                <>
                  <Save aria-hidden /> {isEdit ? 'Save changes' : 'Add service'}
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
