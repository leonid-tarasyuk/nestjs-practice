import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { NotificationChannel, NotificationMessage } from '../notification.types';

@Injectable()
export class EmailChannel implements NotificationChannel {
  readonly name = 'email';
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    this.transporter = createTransport({
      host: config.getOrThrow<string>('MAIL_HOST'),
      port: config.getOrThrow<number>('MAIL_PORT'),
      secure: false,
    });
    this.from = config.getOrThrow<string>('MAIL_FROM');
  }

  async send(message: NotificationMessage): Promise<void> {
    await this.transporter.sendMail({ from: this.from, ...message });
  }
}
