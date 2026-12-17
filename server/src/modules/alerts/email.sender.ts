import nodemailer from 'nodemailer';
import { env, type SmtpConfig } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailDeliveryResult {
  status: 'sent' | 'failed' | 'skipped';
  provider: 'smtp' | 'none';
  /** Safe, human-readable explanation — never contains credentials or raw SMTP internals. */
  detail: string | null;
}

export interface EmailSender {
  readonly provider: 'smtp' | 'none';
  readonly configured: boolean;
  /** Why delivery is skipped when the sender is not configured; null when ready. */
  readonly skipReason: string | null;
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}

export interface SmtpTransportInfo {
  messageId?: string;
  accepted?: unknown[];
  rejected?: unknown[];
}

export interface SmtpTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<SmtpTransportInfo>;
}

export type SmtpTransportFactory = (options: SmtpTransportOptions) => SmtpTransport;

const DELIVERY_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
} as const;

const defaultTransportFactory: SmtpTransportFactory = (options) =>
  nodemailer.createTransport(options) as unknown as SmtpTransport;

/** Returns the honest reason email delivery is unavailable, or null when SMTP is ready. */
export function smtpSkipReason(smtp: SmtpConfig): string | null {
  if (!smtp.alertsEnabled) {
    return 'Email alerts are disabled on the server (ALERT_EMAIL_ENABLED=false).';
  }
  if (!smtp.host.trim()) {
    return 'SMTP is not configured on the server, so the alert was recorded as skipped instead of sent.';
  }
  if (!smtp.from.trim()) {
    return 'SMTP_FROM is not configured on the server, so the alert was recorded as skipped instead of sent.';
  }
  return null;
}

/**
 * Builds the email provider boundary for CloudPulse alerts.
 * Without a configured SMTP server every send resolves honestly to `skipped`.
 */
export function createEmailSender(
  smtp: SmtpConfig,
  transportFactory: SmtpTransportFactory = defaultTransportFactory,
): EmailSender {
  const skipReason = smtpSkipReason(smtp);

  if (skipReason) {
    return {
      provider: 'none',
      configured: false,
      skipReason,
      async send(): Promise<EmailDeliveryResult> {
        return { status: 'skipped', provider: 'none', detail: skipReason };
      },
    };
  }

  let transport: SmtpTransport | null = null;
  const getTransport = (): SmtpTransport => {
    if (!transport) {
      transport = transportFactory({
        host: smtp.host.trim(),
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user.trim() ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
        ...DELIVERY_TIMEOUTS,
      });
    }
    return transport;
  };

  return {
    provider: 'smtp',
    configured: true,
    skipReason: null,
    async send(message: EmailMessage): Promise<EmailDeliveryResult> {
      try {
        const info = await getTransport().sendMail({
          from: smtp.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        const accepted = Array.isArray(info.accepted) ? info.accepted.length : null;
        const rejected = Array.isArray(info.rejected) ? info.rejected.length : 0;
        if (rejected > 0 && accepted === 0) {
          return {
            status: 'failed',
            provider: 'smtp',
            detail: 'The SMTP server rejected the recipient address.',
          };
        }
        return { status: 'sent', provider: 'smtp', detail: 'Accepted by the SMTP server.' };
      } catch (error) {
        const code =
          (error as { code?: string } | null)?.code ??
          (error instanceof Error ? error.name : 'UNKNOWN');
        logger.warn({ code }, 'Alert email delivery failed');
        return {
          status: 'failed',
          provider: 'smtp',
          detail: 'SMTP delivery failed. Check the server SMTP settings and logs.',
        };
      }
    },
  };
}

let activeSender: EmailSender = createEmailSender(env.smtp);

/** The sender used for all outbound alert email. */
export function getEmailSender(): EmailSender {
  return activeSender;
}

/**
 * Replaces the active sender. Used by tests to simulate SMTP outcomes at the provider boundary;
 * production code relies on the sender built from environment configuration.
 */
export function setEmailSender(sender: EmailSender): void {
  activeSender = sender;
}

/** Restores the sender built from the current environment's SMTP settings. */
export function resetEmailSender(): void {
  activeSender = createEmailSender(env.smtp);
}
