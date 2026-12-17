import { describe, expect, it, vi } from 'vitest';
import type { SmtpConfig } from '../../src/config/env.js';
import {
  createEmailSender,
  smtpSkipReason,
  type EmailMessage,
  type SmtpTransport,
  type SmtpTransportFactory,
  type SmtpTransportOptions,
} from '../../src/modules/alerts/email.sender.js';

const baseSmtp: SmtpConfig = {
  host: 'smtp.example.test',
  port: 587,
  secure: false,
  user: '',
  pass: '',
  from: 'CloudPulse Alerts <alerts@example.test>',
  alertsEnabled: true,
};

const message: EmailMessage = {
  to: 'operator@example.test',
  subject: '[CloudPulse] API is down',
  text: 'plain body',
  html: '<p>html body</p>',
};

function fakeTransport(sendMail = vi.fn(async () => ({ accepted: ['operator@example.test'], rejected: [] }))): {
  transport: SmtpTransport;
  sendMail: typeof sendMail;
} {
  return { transport: { sendMail }, sendMail };
}

describe('smtpSkipReason', () => {
  it('explains each missing configuration without pretending email was sent', () => {
    expect(smtpSkipReason(baseSmtp)).toBeNull();
    expect(smtpSkipReason({ ...baseSmtp, host: '  ' })).toContain('SMTP is not configured');
    expect(smtpSkipReason({ ...baseSmtp, alertsEnabled: false })).toContain('ALERT_EMAIL_ENABLED=false');
    expect(smtpSkipReason({ ...baseSmtp, from: '' })).toContain('SMTP_FROM is not configured');
  });
});

describe('createEmailSender', () => {
  it('reports skipped without touching any transport when SMTP is not configured', async () => {
    const factory = vi.fn<SmtpTransportFactory>();
    const sender = createEmailSender({ ...baseSmtp, host: '' }, factory);

    expect(sender.provider).toBe('none');
    expect(sender.configured).toBe(false);
    expect(sender.skipReason).toContain('SMTP is not configured');

    const result = await sender.send(message);
    expect(result).toEqual({ status: 'skipped', provider: 'none', detail: sender.skipReason });
    expect(factory).not.toHaveBeenCalled();
  });

  it('reports skipped when server-level email alerts are disabled', async () => {
    const factory = vi.fn<SmtpTransportFactory>();
    const sender = createEmailSender({ ...baseSmtp, alertsEnabled: false }, factory);

    expect(sender.configured).toBe(false);
    const result = await sender.send(message);
    expect(result.status).toBe('skipped');
    expect(result.provider).toBe('none');
    expect(factory).not.toHaveBeenCalled();
  });

  it('sends through the SMTP transport, reuses it and reports accepted delivery', async () => {
    const { transport, sendMail } = fakeTransport();
    const optionsSeen: SmtpTransportOptions[] = [];
    const factory = vi.fn<SmtpTransportFactory>((options) => {
      optionsSeen.push(options);
      return transport;
    });
    const sender = createEmailSender(
      { ...baseSmtp, host: ' smtp.example.test ', user: 'mailer', pass: 'secret-pass' },
      factory,
    );

    expect(sender.provider).toBe('smtp');
    expect(sender.configured).toBe(true);
    expect(sender.skipReason).toBeNull();

    const first = await sender.send(message);
    const second = await sender.send({ ...message, to: 'second@example.test' });

    expect(first).toEqual({ status: 'sent', provider: 'smtp', detail: 'Accepted by the SMTP server.' });
    expect(second.status).toBe('sent');
    expect(factory).toHaveBeenCalledTimes(1);
    expect(optionsSeen[0]).toMatchObject({
      host: 'smtp.example.test',
      port: 587,
      secure: false,
      auth: { user: 'mailer', pass: 'secret-pass' },
    });
    expect(optionsSeen[0]?.connectionTimeout).toBeGreaterThan(0);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail).toHaveBeenNthCalledWith(1, {
      from: baseSmtp.from,
      to: 'operator@example.test',
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    expect(sendMail).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ to: 'second@example.test' }),
    );
  });

  it('omits auth when no SMTP user is configured', async () => {
    const { transport } = fakeTransport();
    const optionsSeen: SmtpTransportOptions[] = [];
    const sender = createEmailSender(baseSmtp, (options) => {
      optionsSeen.push(options);
      return transport;
    });

    await sender.send(message);
    expect(optionsSeen[0]?.auth).toBeUndefined();
  });

  it('marks a rejected recipient as failed instead of sent', async () => {
    const { transport } = fakeTransport(
      vi.fn(async () => ({ accepted: [], rejected: ['operator@example.test'] })),
    );
    const sender = createEmailSender(baseSmtp, () => transport);

    const result = await sender.send(message);
    expect(result).toEqual({
      status: 'failed',
      provider: 'smtp',
      detail: 'The SMTP server rejected the recipient address.',
    });
  });

  it('turns transport errors into a safe failed result without leaking details', async () => {
    const { transport } = fakeTransport(
      vi.fn(async () => {
        const error = new Error('535 authentication failed for user secret-user');
        (error as { code?: string }).code = 'EAUTH';
        throw error;
      }),
    );
    const sender = createEmailSender(baseSmtp, () => transport);

    const result = await sender.send(message);
    expect(result.status).toBe('failed');
    expect(result.provider).toBe('smtp');
    expect(result.detail).toContain('SMTP delivery failed');
    expect(result.detail).not.toContain('secret-user');
    expect(result.detail).not.toContain('535');
  });
});
