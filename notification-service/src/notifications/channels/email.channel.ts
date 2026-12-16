import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { NotificationChannel, NotificationMessage } from '../notification-channel';

@Injectable()
export class EmailChannel implements NotificationChannel {
  readonly name = 'email';
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    const user = config.get<string>('MAIL_USER');
    this.transporter = createTransport({
      host: config.getOrThrow<string>('MAIL_HOST'),
      port: config.getOrThrow<number>('MAIL_PORT'),
      secure: config.get<boolean>('MAIL_SECURE') ?? false,
      // Mailpit needs no login; a real provider does (MAIL_USER + MAIL_PASSWORD).
      ...(user && { auth: { user, pass: config.getOrThrow<string>('MAIL_PASSWORD') } }),
      // nodemailer waits up to 2 min by default: fail fast so the consumer can retry.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
    this.from = config.getOrThrow<string>('MAIL_FROM');
  }

  async send(message: NotificationMessage): Promise<void> {
    await this.transporter.sendMail({ from: this.from, ...message });
  }
}
