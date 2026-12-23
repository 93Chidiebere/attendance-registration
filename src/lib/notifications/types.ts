export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  readonly providerName: string;
  sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; messageId: string }>;
}

export interface SmsMessage {
  toPhone: string;
  body: string;
}

/**
 * Specification Section 3 & 18: SMS provider sits behind an interface
 * so Termii, Africa's Talking, or Twilio can be plugged in later.
 */
export interface SmsProvider {
  readonly providerName: string;
  sendSms(msg: SmsMessage): Promise<{ delivered: boolean; messageId: string }>;
}
