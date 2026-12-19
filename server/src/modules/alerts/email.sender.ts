import { env, type AgentMailConfig } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import {
  createAgentMailTransport,
  type AgentMailErrorCode,
  type AgentMailTransportOptions,
} from './agentmail.transport.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Deterministic key so retries of the same alert never produce a second email. */
  idempotencyKey?: string;
}

export interface EmailDeliveryResult {
  /** `accepted` means the provider accepted the message — never proof of inbox delivery. */
  status: 'accepted' | 'failed' | 'skipped';
  provider: 'agentmail' | 'none';
  /** Safe, human-readable explanation — never contains credentials or raw provider internals. */
  detail: string;
  errorCode?: AgentMailErrorCode | null;
  messageId?: string | null;
  threadId?: string | null;
  attempts?: number;
}

export interface EmailSender {
  readonly provider: 'agentmail' | 'none';
  readonly configured: boolean;
  /** Why delivery is skipped when the sender is not configured; null when ready. */
  readonly skipReason: string | null;
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}

export type AgentMailSenderOptions = Omit<AgentMailTransportOptions, 'apiKey' | 'inboxId'>;

/** Returns the honest reason email delivery is unavailable, or null when AgentMail is ready. */
export function agentMailSkipReason(config: AgentMailConfig): string | null {
  if (!config.alertsEnabled) {
    return 'Email alerts are disabled on the server (ALERT_EMAIL_ENABLED=false).';
  }
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    return 'AgentMail is not configured on the server (AGENTMAIL_API_KEY is missing), so the alert was recorded as skipped instead of sent.';
  }
  if (/\s/.test(apiKey)) {
    return 'AGENTMAIL_API_KEY is malformed on the server, so the alert was recorded as skipped instead of sent.';
  }
  if (!config.inboxId.trim()) {
    return 'AGENTMAIL_INBOX_ID is not configured on the server, so the alert was recorded as skipped instead of sent.';
  }
  return null;
}

/**
 * Transactional signup email is independent of ALERT_EMAIL_ENABLED: disabling alert
 * notifications must not prevent account verification codes from being delivered.
 */
export function agentMailTransactionalSkipReason(config: AgentMailConfig): string | null {
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    return 'AgentMail is not configured on the server (AGENTMAIL_API_KEY is missing).';
  }
  if (/\s/.test(apiKey)) {
    return 'AGENTMAIL_API_KEY is malformed on the server.';
  }
  if (!config.inboxId.trim()) {
    return 'AGENTMAIL_INBOX_ID is not configured on the server.';
  }
  return null;
}

function buildAgentMailSender(
  agentmail: AgentMailConfig,
  skipReason: string | null,
  options: AgentMailSenderOptions,
): EmailSender {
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

  const transport = createAgentMailTransport({
    ...options,
    apiKey: agentmail.apiKey,
    inboxId: agentmail.inboxId,
  });

  return {
    provider: 'agentmail',
    configured: true,
    skipReason: null,
    async send(message: EmailMessage): Promise<EmailDeliveryResult> {
      try {
        const result = await transport.send({
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
          ...(message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : {}),
        });
        if (result.status === 'accepted') {
          return {
            status: 'accepted',
            provider: 'agentmail',
            detail:
              'Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.',
            errorCode: null,
            messageId: result.messageId,
            threadId: result.threadId,
            attempts: result.attempts,
          };
        }
        logger.warn(
          { provider: 'agentmail', errorCode: result.errorCode, attempts: result.attempts },
          'AgentMail delivery failed',
        );
        return {
          status: 'failed',
          provider: 'agentmail',
          detail: result.detail,
          errorCode: result.errorCode,
          attempts: result.attempts,
        };
      } catch (error) {
        logger.warn(
          {
            provider: 'agentmail',
            errorType: error instanceof Error ? error.name : 'unknown',
          },
          'Unexpected AgentMail delivery error',
        );
        return {
          status: 'failed',
          provider: 'agentmail',
          detail: 'AgentMail delivery failed unexpectedly. Check the API logs.',
          errorCode: 'UNKNOWN',
          attempts: 0,
        };
      }
    },
  };
}

/**
 * Builds the email provider boundary for CloudPulse alerts.
 * Without an AgentMail API key every send resolves honestly to `skipped`.
 */
export function createEmailSender(
  agentmail: AgentMailConfig,
  options: AgentMailSenderOptions = {},
): EmailSender {
  return buildAgentMailSender(agentmail, agentMailSkipReason(agentmail), options);
}

/**
 * Builds the provider boundary for transactional account emails (signup OTPs).
 * It requires AgentMail credentials but not ALERT_EMAIL_ENABLED.
 */
export function createOtpEmailSender(
  agentmail: AgentMailConfig,
  options: AgentMailSenderOptions = {},
): EmailSender {
  return buildAgentMailSender(agentmail, agentMailTransactionalSkipReason(agentmail), options);
}

let activeSender: EmailSender = createEmailSender(env.agentmail);
let activeOtpSender: EmailSender = createOtpEmailSender(env.agentmail);
let senderOverride: EmailSender | null = null;
let otpSenderOverride: EmailSender | null = null;

/** The sender used for all outbound alert email. */
export function getEmailSender(): EmailSender {
  return senderOverride ?? activeSender;
}

/** The sender used for account verification email. */
export function getOtpEmailSender(): EmailSender {
  return otpSenderOverride ?? senderOverride ?? activeOtpSender;
}

/**
 * Replaces the active sender for tests to simulate provider outcomes at the email boundary;
 * production code relies on the sender built from environment configuration.
 */
export function setEmailSender(sender: EmailSender): void {
  senderOverride = sender;
}

/** Replaces only the transactional OTP sender (used by isolated local stacks and tests). */
export function setOtpEmailSender(sender: EmailSender): void {
  otpSenderOverride = sender;
}

/** Clears only the transactional OTP sender override, keeping any alert sender override. */
export function resetOtpEmailSender(): void {
  otpSenderOverride = null;
}

/** Restores the senders built from the current environment's AgentMail settings. */
export function resetEmailSender(): void {
  senderOverride = null;
  otpSenderOverride = null;
  activeSender = createEmailSender(env.agentmail);
  activeOtpSender = createOtpEmailSender(env.agentmail);
}
