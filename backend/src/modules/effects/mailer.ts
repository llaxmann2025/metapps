import nodemailer from 'nodemailer';
import { query } from '../../lib/db';
import { logger } from '../../lib/logger';
import { UUID } from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Mailer Abstraction
// Cloud-agnostic email dispatch.
// Providers: smtp (direct), ses (AWS), sendgrid, console (dev)
// Configured via MAILER_PROVIDER env var.
// Per-tenant SMTP overrides via tenant.smtp_config.
// ─────────────────────────────────────────────────────────────────────────────

interface MailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  from?: string;
}

type Transport = nodemailer.Transporter;

let defaultTransport: Transport | null = null;
const tenantTransports = new Map<string, Transport>();

function getDefaultTransport(): Transport {
  if (defaultTransport) return defaultTransport;

  const provider = process.env.MAILER_PROVIDER ?? 'console';

  if (provider === 'console') {
    defaultTransport = nodemailer.createTransport({
      streamTransport: true,
      newline: 'unix',
      buffer: true,
    });
    return defaultTransport;
  }

  if (provider === 'smtp') {
    defaultTransport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT ?? '587'),
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    return defaultTransport;
  }

  if (provider === 'ses') {
    // AWS SES via nodemailer-ses-transport or direct SMTP endpoint
    defaultTransport = nodemailer.createTransport({
      host: `email-smtp.${process.env.AWS_REGION ?? 'us-east-1'}.amazonaws.com`,
      port: 587,
      secure: false,
      auth: {
        user: process.env.SES_SMTP_USER,
        pass: process.env.SES_SMTP_PASS,
      },
    });
    return defaultTransport;
  }

  if (provider === 'sendgrid') {
    defaultTransport = nodemailer.createTransport({
      host: 'smtp.sendgrid.net',
      port: 587,
      secure: false,
      auth: {
        user: 'apikey',
        pass: process.env.SENDGRID_API_KEY,
      },
    });
    return defaultTransport;
  }

  // Fallback: console
  defaultTransport = nodemailer.createTransport({ jsonTransport: true });
  return defaultTransport;
}

async function getTenantTransport(tenantId: UUID): Promise<Transport | null> {
  if (tenantTransports.has(tenantId)) {
    return tenantTransports.get(tenantId)!;
  }

  const result = await query(
    'SELECT smtp_config FROM tenants WHERE id = $1',
    [tenantId]
  );

  if (!result.rows[0]?.smtp_config) return null;

  const cfg = result.rows[0].smtp_config as {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from_address: string;
    from_name: string;
  };

  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
  });

  tenantTransports.set(tenantId, transport);
  return transport;
}

export async function sendEmail(
  tenantId: UUID,
  message: MailMessage
): Promise<void> {
  const provider = process.env.MAILER_PROVIDER ?? 'console';

  if (provider === 'console') {
    logger.info('EMAIL (console)', {
      to: message.to,
      subject: message.subject,
      text: message.text.substring(0, 200),
    });
    return;
  }

  try {
    // Try tenant-specific transport first
    const transport = (await getTenantTransport(tenantId)) ?? getDefaultTransport();

    const fromAddress =
      process.env.MAIL_FROM ?? `Greenfield <noreply@greenfield.io>`;

    await transport.sendMail({
      from: message.from ?? fromAddress,
      to: Array.isArray(message.to) ? message.to.join(', ') : message.to,
      subject: message.subject,
      text: message.text,
      html: message.html ?? message.text,
    });

    logger.debug('Email sent', {
      to: message.to,
      subject: message.subject,
      tenant_id: tenantId,
    });
  } catch (error) {
    logger.error('Email delivery failed', {
      to: message.to,
      subject: message.subject,
      tenant_id: tenantId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
