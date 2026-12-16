import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  NOTIFICATION_CHANNELS,
  NotificationChannel,
  NotificationEvent,
  NotificationMessage,
} from './notification.types';

/**
 * Turns domain events into messages and fans them out to every registered channel.
 * Delivery is fire-and-forget: a failing channel is logged and never breaks the caller.
 * Identical critical alerts are sent at most once per window, so an error storm
 * does not flood the admin mailbox.
 */
@Injectable()
export class NotificationService {
  static readonly CRITICAL_ALERT_WINDOW_MS = 5 * 60 * 1000;
  /** Distinct critical alerts sent per window; the rest are suppressed (and the map stays small). */
  static readonly MAX_CRITICAL_ALERTS_PER_WINDOW = 20;

  private readonly logger = new Logger(NotificationService.name);
  private readonly alertEmail: string;
  /** Last send time per critical-alert key (message + context). */
  private readonly lastCriticalAlert = new Map<string, number>();

  constructor(
    @Inject(NOTIFICATION_CHANNELS) private readonly channels: NotificationChannel[],
    config: ConfigService,
  ) {
    this.alertEmail = config.getOrThrow<string>('ADMIN_ALERT_EMAIL');
  }

  notify(event: NotificationEvent): void {
    if (event.type === 'system.critical-error' && this.isThrottled(event)) {
      this.logger.warn(`Critical alert suppressed (already sent recently): ${event.message}`);
      return;
    }
    const message = this.render(event);
    for (const channel of this.channels) {
      channel
        .send(message)
        // The recipient address is personal data, so it is not logged.
        .then(() => this.logger.log(`Sent "${event.type}" via ${channel.name}`))
        .catch((err: Error) =>
          this.logger.error(`Failed to send "${event.type}" via ${channel.name}: ${err.message}`),
        );
    }
  }

  private isThrottled(event: { message: string; context?: string }): boolean {
    const now = Date.now();
    const window = NotificationService.CRITICAL_ALERT_WINDOW_MS;
    for (const [key, sentAt] of this.lastCriticalAlert) {
      if (now - sentAt > window) this.lastCriticalAlert.delete(key);
    }
    const key = `${event.context ?? ''}|${event.message}`;
    if (this.lastCriticalAlert.has(key)) return true;
    if (this.lastCriticalAlert.size >= NotificationService.MAX_CRITICAL_ALERTS_PER_WINDOW) {
      return true; // an outage producing many different errors: the first ones are enough
    }
    this.lastCriticalAlert.set(key, now);
    return false;
  }

  private render(event: NotificationEvent): NotificationMessage {
    switch (event.type) {
      case 'user.registered':
        return {
          to: event.to,
          subject: 'Welcome to Pizza Delivery!',
          text: `Hi ${event.firstName}, your account has been created. Enjoy your pizza!`,
        };
      case 'user.deleted':
        return {
          to: event.to,
          subject: 'Your account has been deleted',
          text: `Hi ${event.firstName}, your Pizza Delivery account has been deleted. We hope to see you again.`,
        };
      case 'system.critical-error':
        return {
          to: this.alertEmail,
          subject: `[CRITICAL] ${event.message}`.slice(0, 200),
          text: [`Context: ${event.context ?? 'n/a'}`, '', event.stack ?? event.message].join('\n'),
        };
    }
  }
}
