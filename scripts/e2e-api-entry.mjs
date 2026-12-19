#!/usr/bin/env node
/**
 * Local E2E API launcher.
 *
 * The isolated E2E and screenshot stacks never use real AgentMail credentials. This
 * launcher replaces ONLY the transactional signup-OTP sender with an in-memory capture
 * sink that appends accepted messages to an ephemeral file owned by `e2e-stack.mjs`,
 * then boots the built CloudPulse server. It is local tooling and is never imported by
 * the application or deployed.
 */
import { appendFileSync } from 'node:fs';

const captureFile = process.env.E2E_OTP_CAPTURE_FILE;
if (!captureFile) {
  console.error('[e2e-api-entry] E2E_OTP_CAPTURE_FILE is required');
  process.exit(1);
}

const { setOtpEmailSender } = await import(
  '../server/dist/modules/alerts/email.sender.js'
);

let messageCounter = 0;

setOtpEmailSender({
  provider: 'agentmail',
  configured: true,
  skipReason: null,
  async send(message) {
    messageCounter += 1;
    appendFileSync(
      captureFile,
      `${JSON.stringify({ to: message.to, subject: message.subject, text: message.text })}\n`,
      'utf8',
    );
    return {
      status: 'accepted',
      provider: 'agentmail',
      detail: 'Accepted by the local E2E capture sink (not a real email delivery).',
      errorCode: null,
      messageId: `msg_e2e_otp_${messageCounter}`,
      threadId: null,
      attempts: 1,
    };
  },
});

await import('../server/dist/server.js');
