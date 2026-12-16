import { Logger } from '@nestjs/common';
import { RmqContext } from '@nestjs/microservices';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationsConsumer } from './notifications.consumer';

describe('NotificationsConsumer', () => {
  const message = { content: Buffer.from('{}') };
  let channel: { ack: ReturnType<typeof vi.fn>; nack: ReturnType<typeof vi.fn> };
  let dispatcher: { dispatch: ReturnType<typeof vi.fn> };
  let consumer: NotificationsConsumer;
  let context: RmqContext;
  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    channel = { ack: vi.fn(), nack: vi.fn() };
    dispatcher = { dispatch: vi.fn().mockResolvedValue('sent') };
    consumer = new NotificationsConsumer(dispatcher as never, [0, 0, 0]);
    context = new RmqContext([message as never, channel, 'user.registered', {}]);
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  const registered = { to: 'john@example.com', firstName: 'John' };

  it('dispatches the event and acks the message', async () => {
    await consumer.onUserRegistered(registered, context);
    expect(dispatcher.dispatch).toHaveBeenCalledWith({ type: 'user.registered', ...registered });
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('routes each pattern to its event type', async () => {
    await consumer.onUserDeleted(registered, context);
    await consumer.onCriticalError({ message: 'boom', context: 'GET /x' }, context);
    expect(dispatcher.dispatch.mock.calls.map(([e]) => e.type)).toEqual([
      'user.deleted',
      'system.critical-error',
    ]);
  });

  // Deliberately not sent: the alert is handled.
  it('acks a throttled critical alert', async () => {
    dispatcher.dispatch.mockResolvedValue('throttled');
    await consumer.onCriticalError({ message: 'boom' }, context);
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('retries a failed send and acks once it succeeds', async () => {
    dispatcher.dispatch
      .mockRejectedValueOnce(new Error('SMTP down'))
      .mockRejectedValueOnce(new Error('SMTP down'))
      .mockResolvedValueOnce('sent');
    await consumer.onUserRegistered(registered, context);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(3);
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('dead-letters the message after the last retry, logging no address', async () => {
    dispatcher.dispatch.mockRejectedValue(new Error('SMTP down'));
    await consumer.onUserRegistered(registered, context);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(4);
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
    const logged = logError.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain('SMTP down');
    expect(logged).not.toContain('john@example.com');
  });

  it('waits between retries with the configured delays', async () => {
    vi.useFakeTimers();
    consumer = new NotificationsConsumer(dispatcher as never, [1000, 2000, 4000]);
    dispatcher.dispatch.mockRejectedValue(new Error('SMTP down'));
    const done = consumer.onUserRegistered(registered, context);
    await vi.advanceTimersByTimeAsync(6999);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(4);
    vi.useRealTimers();
  });

  // A poison message: retrying cannot help.
  it('dead-letters an invalid payload at once without dispatching', async () => {
    await consumer.onUserRegistered({ firstName: 'John' }, context);
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  // amqplib throws "Channel closed" when RabbitMQ restarts during a send. The email went out: it
  // must not be sent again here (RabbitMQ redelivers the unacked message anyway).
  it('does not resend when the ack fails', async () => {
    channel.ack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    await expect(consumer.onUserRegistered(registered, context)).resolves.toBeUndefined();
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('survives a failing nack after the last retry', async () => {
    dispatcher.dispatch.mockRejectedValue(new Error('SMTP down'));
    channel.nack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    await expect(consumer.onUserRegistered(registered, context)).resolves.toBeUndefined();
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(4);
  });

  // An SMTP server's reply often quotes the recipient: "550 5.1.1 <john@example.com>: rejected".
  it('never logs an address quoted in the error message', async () => {
    const logWarn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    dispatcher.dispatch.mockRejectedValue(
      Object.assign(
        new Error(
          "Can't send mail - all recipients were rejected: 550 5.1.1 <john@example.com>: Recipient address rejected",
        ),
        { code: 'EENVELOPE', responseCode: 550 },
      ),
    );
    await consumer.onUserRegistered(registered, context);
    const logged = [...logWarn.mock.calls, ...logError.mock.calls]
      .map((args) => String(args[0]))
      .join('\n');
    expect(logged).not.toContain('john@example.com');
    expect(logged).toContain('EENVELOPE');
    expect(logged).toContain('550');
  });
});
