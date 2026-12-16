import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationService } from './notification.service';

describe('NotificationService', () => {
  let channel: { name: string; send: ReturnType<typeof vi.fn> };
  let service: NotificationService;

  beforeEach(() => {
    vi.useFakeTimers();
    channel = { name: 'test', send: vi.fn().mockResolvedValue(undefined) };
    service = new NotificationService([channel], {
      getOrThrow: () => 'alerts@pizza.local',
    } as never);
  });

  afterEach(() => vi.useRealTimers());

  const critical = { type: 'system.critical-error' as const, message: 'boom', context: 'GET /x' };

  it('sends user notifications to the user', () => {
    service.notify({ type: 'user.registered', to: 'john@example.com', firstName: 'John' });
    expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'john@example.com' }));
  });

  it('sends a critical alert to the admin address', () => {
    service.notify(critical);
    expect(channel.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'alerts@pizza.local' }),
    );
  });

  it('suppresses repeated identical critical alerts inside the throttle window', () => {
    service.notify(critical);
    service.notify(critical);
    service.notify(critical);
    expect(channel.send).toHaveBeenCalledTimes(1);
  });

  it('sends the same critical alert again after the window', () => {
    service.notify(critical);
    vi.advanceTimersByTime(NotificationService.CRITICAL_ALERT_WINDOW_MS + 1);
    service.notify(critical);
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  it('does not throttle different critical errors', () => {
    service.notify(critical);
    service.notify({ ...critical, message: 'another' });
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  it('never throttles user notifications', () => {
    const event = { type: 'user.registered' as const, to: 'a@b.c', firstName: 'A' };
    service.notify(event);
    service.notify(event);
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  // Many different errors in one window (an outage) must not become an unbounded email storm
  // or an unbounded in-memory map.
  it('caps the number of distinct critical alerts per window', () => {
    const max = NotificationService.MAX_CRITICAL_ALERTS_PER_WINDOW;
    for (let i = 0; i < max + 5; i++) service.notify({ ...critical, message: `boom ${i}` });
    expect(channel.send).toHaveBeenCalledTimes(max);

    vi.advanceTimersByTime(NotificationService.CRITICAL_ALERT_WINDOW_MS + 1);
    service.notify({ ...critical, message: 'after the window' });
    expect(channel.send).toHaveBeenCalledTimes(max + 1);
  });
});
