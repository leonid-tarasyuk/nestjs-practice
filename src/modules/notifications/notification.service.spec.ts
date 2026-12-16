import { Logger } from '@nestjs/common';
import { BehaviorSubject, NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationService } from './notification.service';

describe('NotificationService (publisher)', () => {
  let status: BehaviorSubject<string>;
  let client: {
    status: BehaviorSubject<string>;
    connect: ReturnType<typeof vi.fn>;
    emit: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  let service: NotificationService;
  let logWarn: ReturnType<typeof vi.spyOn>;

  const registered = {
    type: 'user.registered' as const,
    to: 'john@example.com',
    firstName: 'John',
  };
  const warnings = () => logWarn.mock.calls.map((args) => String(args[0])).join('\n');

  beforeEach(() => {
    status = new BehaviorSubject('disconnected');
    client = {
      status,
      connect: vi.fn().mockResolvedValue(undefined),
      emit: vi.fn().mockReturnValue(of(undefined)),
      close: vi.fn().mockResolvedValue(undefined),
    };
    service = new NotificationService(client as never);
    logWarn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service.onApplicationBootstrap();
  });

  afterEach(async () => {
    await service.onApplicationShutdown();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('publishes the event with its type as pattern and the rest as data', () => {
    status.next('connected');
    service.notify(registered);
    expect(client.emit).toHaveBeenCalledWith('user.registered', {
      to: 'john@example.com',
      firstName: 'John',
    });
  });

  // No guarantee on purpose: an event is never buffered for later, so the request is not slowed
  // down, memory does not grow during an outage and no burst of stale alerts follows it.
  it('drops the event when RabbitMQ is not connected, logging it as lost without the address', () => {
    service.notify(registered);
    expect(client.emit).not.toHaveBeenCalled();
    expect(warnings()).toContain('"user.registered" lost');
    expect(warnings()).not.toContain('john@example.com');
  });

  // "blocked": the broker refuses publishes (resource alarm), they would hang.
  it('treats a blocked connection as unavailable until it is unblocked', () => {
    status.next('connected');
    status.next('blocked');
    service.notify(registered);
    expect(client.emit).not.toHaveBeenCalled();
    status.next('unblocked');
    service.notify(registered);
    expect(client.emit).toHaveBeenCalledTimes(1);
  });

  it('logs the event as lost when publishing fails', () => {
    status.next('connected');
    client.emit.mockReturnValue(throwError(() => new Error('channel closed')));
    expect(() => service.notify(registered)).not.toThrow();
    expect(warnings()).toContain('"user.registered" lost');
    expect(warnings()).toContain('channel closed');
  });

  it('logs the event as lost when the broker does not confirm in time', async () => {
    vi.useFakeTimers();
    status.next('connected');
    client.emit.mockReturnValue(NEVER);
    service.notify(registered);
    expect(warnings()).not.toContain('lost');
    await vi.advanceTimersByTimeAsync(NotificationService.PUBLISH_TIMEOUT_MS);
    expect(warnings()).toContain('"user.registered" lost');
  });

  it('never throws, even when the client throws synchronously', () => {
    status.next('connected');
    client.emit.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => service.notify(registered)).not.toThrow();
    expect(warnings()).toContain('lost');
  });

  // Nest does not retry a failed first connection by itself: without this the API would never
  // publish if it started before RabbitMQ.
  it('keeps trying to connect when RabbitMQ is down at startup', async () => {
    vi.useFakeTimers();
    await service.onApplicationShutdown();
    client.connect.mockClear();
    client.connect.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue(undefined);
    service = new NotificationService(client as never);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NotificationService.RECONNECT_DELAY_MS);
    expect(client.connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(NotificationService.RECONNECT_DELAY_MS * 3);
    expect(client.connect).toHaveBeenCalledTimes(2);
  });

  // Nest rejects connect() with a non-Error value in some cases.
  it('logs the reason of a failed connect whatever was rejected', async () => {
    vi.useFakeTimers();
    client.connect.mockRejectedValue('Error: Connection lost');
    service = new NotificationService(client as never);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(warnings()).toContain('RabbitMQ unavailable (Error: Connection lost)');
  });

  it('stops reconnecting and closes the client on shutdown', async () => {
    vi.useFakeTimers();
    client.connect.mockRejectedValue(new Error('ECONNREFUSED'));
    service = new NotificationService(client as never);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    await service.onApplicationShutdown();
    const calls = client.connect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(NotificationService.RECONNECT_DELAY_MS * 3);
    expect(client.connect.mock.calls.length).toBe(calls);
    expect(client.close).toHaveBeenCalled();
  });
});
