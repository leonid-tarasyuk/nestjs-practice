import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { timeout } from 'rxjs';
import { NotificationEvent } from './notification-events';

export const NOTIFICATIONS_CLIENT = Symbol('NOTIFICATIONS_CLIENT');

/** Nest sometimes rejects or errors with a plain value instead of an Error. */
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Publishes notification events to RabbitMQ; the notification service sends the emails.
 * Fire-and-forget, without a delivery guarantee: callers never wait for or fail because of the
 * broker. While RabbitMQ is unavailable an event is dropped at once and logged as lost, never
 * buffered for later (no growing memory, no burst of stale alerts after an outage).
 */
@Injectable()
export class NotificationService implements OnApplicationBootstrap, OnApplicationShutdown {
  /** A publish not confirmed by the broker within this time is logged as lost. */
  static readonly PUBLISH_TIMEOUT_MS = 2000;
  /** Pause between attempts while the first connection fails (Nest does not retry it). */
  static readonly RECONNECT_DELAY_MS = 5000;

  private readonly logger = new Logger(NotificationService.name);
  private connected = false;
  private stopped = false;
  private reconnectTimer?: NodeJS.Timeout;
  private statusSubscription?: { unsubscribe(): void };

  constructor(@Inject(NOTIFICATIONS_CLIENT) private readonly client: ClientProxy) {}

  onApplicationBootstrap(): void {
    this.statusSubscription = this.client.status.subscribe((status) => {
      // "blocked": the broker refuses publishes (resource alarm), they would hang.
      this.connected = status === 'connected' || status === 'unblocked';
    });
    this.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.statusSubscription?.unsubscribe();
    await this.client.close();
  }

  notify(event: NotificationEvent): void {
    const { type, ...data } = event;
    // The recipient address is personal data, so only the event type is logged.
    const lost = (reason: string) => this.logger.warn(`Notification "${type}" lost: ${reason}`);
    if (!this.connected) {
      lost('RabbitMQ is not connected');
      return;
    }
    try {
      this.client
        .emit(type, data)
        .pipe(timeout(NotificationService.PUBLISH_TIMEOUT_MS))
        .subscribe({ error: (err: unknown) => lost(reasonOf(err)) });
    } catch (err) {
      lost(reasonOf(err));
    }
  }

  private connect(): void {
    this.client.connect().catch((err: unknown) => {
      if (this.stopped) return;
      this.logger.warn(
        `RabbitMQ unavailable (${reasonOf(err)}); retrying in ${NotificationService.RECONNECT_DELAY_MS} ms`,
      );
      this.reconnectTimer = setTimeout(
        () => this.connect(),
        NotificationService.RECONNECT_DELAY_MS,
      );
      this.reconnectTimer.unref();
    });
  }
}
