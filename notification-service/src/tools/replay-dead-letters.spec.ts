import { describe, expect, it, vi } from 'vitest';
import { replayDeadLetters } from './replay-dead-letters';

const message = (body: string, headers: Record<string, unknown> = {}) => ({
  content: Buffer.from(body),
  properties: { contentType: 'application/json', headers },
  fields: {},
});

const fakeChannel = (messages: ReturnType<typeof message>[]) => {
  const queue = [...messages];
  return {
    checkQueue: vi.fn().mockResolvedValue({ messageCount: messages.length }),
    get: vi.fn(async () => queue.shift() ?? false),
    sendToQueue: vi.fn(() => true),
    waitForConfirms: vi.fn().mockResolvedValue(undefined),
    ack: vi.fn(),
    nack: vi.fn(),
  };
};

describe('replayDeadLetters', () => {
  it('moves every dead letter back to the notifications queue and acks it once confirmed', async () => {
    const a = message('{"pattern":"user.registered"}', {
      'x-death': [{ count: 1 }],
      'x-first-death-reason': 'rejected',
    });
    const b = message('{"pattern":"user.deleted"}');
    const channel = fakeChannel([a, b]);

    await expect(replayDeadLetters(channel as never)).resolves.toBe(2);

    expect(channel.sendToQueue).toHaveBeenCalledTimes(2);
    const [queue, content, options] = channel.sendToQueue.mock.calls[0] as unknown as [
      string,
      Buffer,
      { persistent: boolean; headers: Record<string, unknown>; contentType: string },
    ];
    expect(queue).toBe('notifications');
    expect(content.toString()).toBe('{"pattern":"user.registered"}');
    expect(options.persistent).toBe(true);
    expect(options.contentType).toBe('application/json');
    // RabbitMQ's dead-letter bookkeeping does not travel back.
    expect(options.headers).toEqual({});
    expect(channel.waitForConfirms).toHaveBeenCalled();
    expect(channel.ack).toHaveBeenCalledWith(a);
    expect(channel.ack).toHaveBeenCalledWith(b);
  });

  // A message that fails again is dead-lettered again while the replay runs: replaying only what
  // was there at the start prevents an endless loop.
  it('replays at most the number of messages present when it started', async () => {
    const channel = fakeChannel([message('1'), message('2'), message('3')]);
    channel.checkQueue.mockResolvedValue({ messageCount: 2 });
    await expect(replayDeadLetters(channel as never)).resolves.toBe(2);
    expect(channel.get).toHaveBeenCalledTimes(2);
  });

  it('puts a message back into the dead-letter queue when it cannot be republished', async () => {
    const a = message('1');
    const channel = fakeChannel([a]);
    channel.waitForConfirms.mockRejectedValue(new Error('nacked'));
    await expect(replayDeadLetters(channel as never)).rejects.toThrow('nacked');
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(a, false, true);
  });

  it('does nothing when the dead-letter queue is empty', async () => {
    const channel = fakeChannel([]);
    await expect(replayDeadLetters(channel as never)).resolves.toBe(0);
    expect(channel.sendToQueue).not.toHaveBeenCalled();
  });
});
