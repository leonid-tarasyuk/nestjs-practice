import { Controller, Inject, Logger } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import type { Channel, Message } from 'amqplib';
import { NotificationEventType } from '../contracts/notification-events';
import { NotificationDispatcher } from './notification-dispatcher';
import { parseEvent } from './parse-event';

/** Pauses before each retry of a failed send; after the last one the message is dead-lettered. */
export const RETRY_DELAYS_MS = Symbol('RETRY_DELAYS_MS');
export const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Error description for the logs: SMTP replies often quote the recipient
 * ("550 5.1.1 <john@example.com>: ..."), so addresses are masked; nodemailer's code and SMTP
 * response code are kept.
 */
export function describeError(err: unknown): string {
  const { code, responseCode, message } = (err ?? {}) as {
    code?: unknown;
    responseCode?: unknown;
    message?: unknown;
  };
  const text = String(message ?? err).replace(/[^\s<>()"',;:]+@[^\s<>()"',;:]+/g, '<address>');
  const codes = [code, responseCode].filter((c) => c !== undefined && c !== null).join(' ');
  return codes ? `${codes}: ${text}` : text;
}

/**
 * Consumes the notification events (manual ack). A message is acked only after it was handled:
 * sent, or deliberately throttled. A failed send is retried; if it still fails, or the message
 * does not match the contract, it is rejected without requeue and RabbitMQ moves it to the
 * dead-letter queue. Messages without a handler are dead-lettered by Nest itself.
 */
@Controller()
export class NotificationsConsumer {
  private readonly logger = new Logger(NotificationsConsumer.name);

  constructor(
    private readonly dispatcher: NotificationDispatcher,
    @Inject(RETRY_DELAYS_MS) private readonly retryDelaysMs: number[],
  ) {}

  // <string> picks the plain MethodDecorator overload; the typed one wants `unknown` as the
  // second parameter, not RmqContext.
  @EventPattern<string>('user.registered')
  onUserRegistered(@Payload() data: unknown, @Ctx() context: RmqContext) {
    return this.handle('user.registered', data, context);
  }

  @EventPattern<string>('user.deleted')
  onUserDeleted(@Payload() data: unknown, @Ctx() context: RmqContext) {
    return this.handle('user.deleted', data, context);
  }

  @EventPattern<string>('system.critical-error')
  onCriticalError(@Payload() data: unknown, @Ctx() context: RmqContext) {
    return this.handle('system.critical-error', data, context);
  }

  private async handle(type: NotificationEventType, data: unknown, context: RmqContext) {
    const channel = context.getChannelRef() as Channel;
    const message = context.getMessage() as Message;

    const event = parseEvent(type, data);
    if (!event) {
      this.logger.error(`Invalid "${type}" message: moved to the dead-letter queue`);
      this.settle(() => channel.nack(message, false, false), type);
      return;
    }

    for (let attempt = 0; ; attempt++) {
      try {
        await this.dispatcher.dispatch(event);
      } catch (err) {
        const reason = describeError(err);
        if (attempt >= this.retryDelaysMs.length) {
          this.logger.error(
            `Failed to send "${type}" after ${attempt + 1} attempts (${reason}): ` +
              'moved to the dead-letter queue',
          );
          this.settle(() => channel.nack(message, false, false), type);
          return;
        }
        this.logger.warn(`Failed to send "${type}" (${reason}), retrying`);
        await sleep(this.retryDelaysMs[attempt]);
        continue;
      }
      // Outside the retry: the email went out, a failed ack must not send it again.
      this.settle(() => channel.ack(message), type);
      return;
    }
  }

  /**
   * Acks or nacks; the channel may be gone (RabbitMQ restarted, service stopping). Then RabbitMQ
   * redelivers the message, so it is only logged.
   */
  private settle(operation: () => void, type: NotificationEventType): void {
    try {
      operation();
    } catch (err) {
      this.logger.warn(
        `Could not settle "${type}" (${describeError(err)}): RabbitMQ will redeliver it`,
      );
    }
  }
}
