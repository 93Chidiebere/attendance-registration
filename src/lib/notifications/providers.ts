import crypto from "crypto";
import { logger } from "@/lib/logger";
import type { EmailMessage, EmailProvider, SmsMessage, SmsProvider } from "@/lib/notifications/types";

export class LoggedEmailProvider implements EmailProvider {
  public readonly providerName = "logged_email";

  async sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; messageId: string }> {
    const messageId = `email-${crypto.randomUUID()}`;
    logger.info(
      { provider: this.providerName, messageId, subject: msg.subject },
      "Dispatched notification email",
    );
    return { delivered: true, messageId };
  }
}

export class WebhookEmailProvider implements EmailProvider {
  public readonly providerName = "webhook_email";
  private readonly webhookUrl: string;

  constructor(webhookUrl: string) {
    this.webhookUrl = webhookUrl;
  }

  async sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; messageId: string }> {
    const res = await fetch(this.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(msg),
    });
    return {
      delivered: res.ok,
      messageId: `wh-${crypto.randomUUID()}`,
    };
  }
}

export class NoopSmsProvider implements SmsProvider {
  public readonly providerName = "noop_sms";

  async sendSms(_msg: SmsMessage): Promise<{ delivered: boolean; messageId: string }> {
    return { delivered: false, messageId: `sms-noop-${crypto.randomUUID()}` };
  }
}

export function getEmailProvider(): EmailProvider {
  const url = process.env.EMAIL_WEBHOOK_URL?.trim();
  if (url) return new WebhookEmailProvider(url);
  return new LoggedEmailProvider();
}

export function getSmsProvider(): SmsProvider {
  return new NoopSmsProvider();
}
