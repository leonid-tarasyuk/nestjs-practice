import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationEvent } from '../contracts/notification-events';
import {
  NOTIFICATION_CHANNELS,
  NotificationChannel,
  NotificationMessage,
} from './notification-channel';

/**
 * Turns an event into a message and sends it through every registered channel.
 * Identical critical alerts are sent at most once per window, so an error storm does not flood
 * the admin mailbox. The window is kept in memory, so it applies per service instance.
 * A failing channel makes dispatch() reject: the consumer retries and finally dead-letters.
 */
@Injectable()
export class NotificationDispatcher {
  static readonly CRITICAL_ALERT_WINDOW_MS = 5 * 60 * 1000;
  /** Distinct critical alerts sent per window; the rest are suppressed (and the map stays small). */
  static readonly MAX_CRITICAL_ALERTS_PER_WINDOW = 20;

  private readonly logger = new Logger(NotificationDispatcher.name);
  private readonly alertEmail: string;
  /** Last send time per critical-alert key (message + context). */
  private readonly lastCriticalAlert = new Map<string, number>();

  constructor(
    @Inject(NOTIFICATION_CHANNELS) private readonly channels: NotificationChannel[],
    config: ConfigService,
  ) {
    this.alertEmail = config.getOrThrow<string>('ADMIN_ALERT_EMAIL');
  }

  async dispatch(event: NotificationEvent): Promise<'sent' | 'throttled'> {
    const alertKey = event.type === 'system.critical-error' ? this.alertKey(event) : undefined;
    if (alertKey !== undefined && this.isThrottled(alertKey)) {
      this.logger.warn(`Critical alert suppressed (already sent recently): ${alertKey}`);
      return 'throttled';
    }

    const message = this.render(event);
    try {
      await Promise.all(this.channels.map((channel) => channel.send(message)));
    } catch (err) {
      // A retry of this alert must not count as "already sent".
      if (alertKey !== undefined) this.lastCriticalAlert.delete(alertKey);
      throw err;
    }
    // The recipient address is personal data, so it is not logged.
    this.logger.log(`Sent "${event.type}" via ${this.channels.map((c) => c.name).join(', ')}`);
    return 'sent';
  }

  private alertKey(event: { message: string; context?: string }): string {
    return `${event.context ?? ''}|${event.message}`;
  }

  /** Records the alert as sent now unless it is throttled. */
  private isThrottled(key: string): boolean {
    const now = Date.now();
    const window = NotificationDispatcher.CRITICAL_ALERT_WINDOW_MS;
    for (const [k, sentAt] of this.lastCriticalAlert) {
      if (now - sentAt > window) this.lastCriticalAlert.delete(k);
    }
    if (this.lastCriticalAlert.has(key)) return true;
    if (this.lastCriticalAlert.size >= NotificationDispatcher.MAX_CRITICAL_ALERTS_PER_WINDOW) {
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
