import * as Joi from 'joi';

/** Environment of the notification service; validated once at startup. */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  RABBITMQ_URL: Joi.string()
    .uri({ scheme: ['amqp', 'amqps'] })
    .required(),
  MAIL_HOST: Joi.string().required(),
  MAIL_PORT: Joi.number().default(1025),
  /** TLS from the start (usually port 465). Port 587 upgrades with STARTTLS when offered. */
  MAIL_SECURE: Joi.boolean().default(false),
  /** SMTP login (a real mail provider); both or neither. */
  MAIL_USER: Joi.string().empty('').optional(),
  MAIL_PASSWORD: Joi.string().empty('').optional(),
  MAIL_FROM: Joi.string().required(),
  ADMIN_ALERT_EMAIL: Joi.string().email({ tlds: false }).required(),
  /**
   * Pauses (ms) before each retry of a failed send, comma-separated; after the last retry the
   * message is dead-lettered. Empty = no retries.
   */
  RETRY_DELAYS_MS: Joi.any()
    .default([1000, 2000, 4000])
    .custom((raw: unknown, helpers) => {
      if (Array.isArray(raw)) return raw; // the default
      if (typeof raw !== 'string') return helpers.error('any.invalid');
      if (raw.trim() === '') return [];
      const delays = raw.split(',').map((part) => part.trim());
      if (!delays.every((d) => /^\d+$/.test(d))) return helpers.error('any.invalid');
      return delays.map(Number);
    }),
}).and('MAIL_USER', 'MAIL_PASSWORD');
