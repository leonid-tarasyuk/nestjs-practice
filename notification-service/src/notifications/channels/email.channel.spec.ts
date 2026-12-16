import { beforeEach, describe, expect, it, vi } from 'vitest';

const createTransport = vi.fn();
vi.mock('nodemailer', () => ({ createTransport }));

const { EmailChannel } = await import('./email.channel');

const values: Record<string, unknown> = {
  MAIL_HOST: 'mailpit',
  MAIL_PORT: 1025,
  MAIL_FROM: 'Pizza <no-reply@pizza.local>',
  MAIL_SECURE: false,
};
const configWith = (overrides: Record<string, unknown> = {}) => {
  const all = { ...values, ...overrides };
  return { get: (key: string) => all[key], getOrThrow: (key: string) => all[key] };
};
const config = configWith();

describe('EmailChannel', () => {
  const sendMail = vi.fn().mockResolvedValue({});

  beforeEach(() => {
    createTransport.mockReset().mockReturnValue({ sendMail });
  });

  // nodemailer waits up to 2 minutes by default; an unreachable SMTP server would hold a
  // message (and a prefetch slot) that long before the consumer could retry.
  it('gives up on an unreachable or silent SMTP server within seconds', () => {
    new EmailChannel(config as never);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'mailpit',
        port: 1025,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 30_000,
      }),
    );
  });

  it('sends the message from MAIL_FROM', async () => {
    await new EmailChannel(config as never).send({ to: 'a@b.c', subject: 's', text: 't' });
    expect(sendMail).toHaveBeenCalledWith({
      from: 'Pizza <no-reply@pizza.local>',
      to: 'a@b.c',
      subject: 's',
      text: 't',
    });
  });

  it('connects without TLS and without a login by default (Mailpit)', () => {
    new EmailChannel(config as never);
    const options = createTransport.mock.calls[0][0];
    expect(options.secure).toBe(false);
    expect(options.auth).toBeUndefined();
  });

  it('uses TLS and the SMTP login when configured', () => {
    new EmailChannel(
      configWith({ MAIL_SECURE: true, MAIL_USER: 'apikey', MAIL_PASSWORD: 's3cret' }) as never,
    );
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ secure: true, auth: { user: 'apikey', pass: 's3cret' } }),
    );
  });
});
