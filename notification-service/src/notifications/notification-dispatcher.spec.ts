import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDispatcher } from './notification-dispatcher';

describe('NotificationDispatcher', () => {
  let channel: { name: string; send: ReturnType<typeof vi.fn> };
  let dispatcher: NotificationDispatcher;

  beforeEach(() => {
    vi.useFakeTimers();
    channel = { name: 'test', send: vi.fn().mockResolvedValue(undefined) };
    dispatcher = new NotificationDispatcher([channel], {
      getOrThrow: () => 'alerts@pizza.local',
    } as never);
  });

  afterEach(() => vi.useRealTimers());

  const critical = { type: 'system.critical-error' as const, message: 'boom', context: 'GET /x' };

  it('sends the welcome email to the user', async () => {
    await expect(
      dispatcher.dispatch({ type: 'user.registered', to: 'john@example.com', firstName: 'John' }),
    ).resolves.toBe('sent');
    expect(channel.send).toHaveBeenCalledWith({
      to: 'john@example.com',
      subject: 'Welcome to Pizza Delivery!',
      text: 'Hi John, your account has been created. Enjoy your pizza!',
    });
  });

  it('sends the account-deleted email to the user', async () => {
    await dispatcher.dispatch({ type: 'user.deleted', to: 'john@example.com', firstName: 'John' });
    expect(channel.send).toHaveBeenCalledWith({
      to: 'john@example.com',
      subject: 'Your account has been deleted',
      text: 'Hi John, your Pizza Delivery account has been deleted. We hope to see you again.',
    });
  });

  it('sends a critical alert to the admin address', async () => {
    await dispatcher.dispatch({ ...critical, stack: 'Error: boom\n    at x' });
    expect(channel.send).toHaveBeenCalledWith({
      to: 'alerts@pizza.local',
      subject: '[CRITICAL] boom',
      text: 'Context: GET /x\n\nError: boom\n    at x',
    });
  });

  it('suppresses repeated identical critical alerts inside the throttle window', async () => {
    await dispatcher.dispatch(critical);
    await expect(dispatcher.dispatch(critical)).resolves.toBe('throttled');
    await dispatcher.dispatch(critical);
    expect(channel.send).toHaveBeenCalledTimes(1);
  });

  it('sends the same critical alert again after the window', async () => {
    await dispatcher.dispatch(critical);
    vi.advanceTimersByTime(NotificationDispatcher.CRITICAL_ALERT_WINDOW_MS + 1);
    await dispatcher.dispatch(critical);
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  it('does not throttle different critical errors', async () => {
    await dispatcher.dispatch(critical);
    await dispatcher.dispatch({ ...critical, message: 'another' });
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  it('never throttles user notifications', async () => {
    const event = { type: 'user.registered' as const, to: 'a@b.c', firstName: 'A' };
    await dispatcher.dispatch(event);
    await dispatcher.dispatch(event);
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  // Many different errors in one window (an outage) must not become an unbounded email storm
  // or an unbounded in-memory map.
  it('caps the number of distinct critical alerts per window', async () => {
    const max = NotificationDispatcher.MAX_CRITICAL_ALERTS_PER_WINDOW;
    for (let i = 0; i < max + 5; i++) {
      await dispatcher.dispatch({ ...critical, message: `boom ${i}` });
    }
    expect(channel.send).toHaveBeenCalledTimes(max);

    vi.advanceTimersByTime(NotificationDispatcher.CRITICAL_ALERT_WINDOW_MS + 1);
    await dispatcher.dispatch({ ...critical, message: 'after the window' });
    expect(channel.send).toHaveBeenCalledTimes(max + 1);
  });

  // The consumer retries and finally dead-letters the message, so a failure must surface.
  it('rejects when a channel fails', async () => {
    channel.send.mockRejectedValue(new Error('SMTP down'));
    await expect(
      dispatcher.dispatch({ type: 'user.registered', to: 'a@b.c', firstName: 'A' }),
    ).rejects.toThrow('SMTP down');
  });

  // Otherwise the consumer's retry of a failed alert would count as "already sent" and be acked.
  it('lets a retry send a critical alert whose first send failed', async () => {
    channel.send.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(dispatcher.dispatch(critical)).rejects.toThrow('SMTP down');
    await expect(dispatcher.dispatch(critical)).resolves.toBe('sent');
    expect(channel.send).toHaveBeenCalledTimes(2);
  });
});
