import * as Joi from 'joi';

/** Values from .env.example: fine for local runs, refused when NODE_ENV=production. */
const PLACEHOLDER_SECRET = /^change-me/;
const EXAMPLE_ADMIN_PASSWORD = 'Admin123!';

const productionSecret = Joi.string()
  .min(16)
  .required()
  .when('NODE_ENV', {
    is: 'production',
    then: Joi.string().pattern(PLACEHOLDER_SECRET, { invert: true }).messages({
      'string.pattern.invert.base': '{{#label}} still has the .env.example placeholder value',
    }),
  });

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(3000),
  /** Comma-separated list of allowed browser origins; empty = CORS disabled. */
  CORS_ORIGINS: Joi.string().allow('').default(''),
  SWAGGER_ENABLED: Joi.boolean().default(true),
  /** Express 'trust proxy': empty = off; 'true', a hop count ('1') or trusted addresses. */
  TRUST_PROXY: Joi.string().allow('').default(''),

  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),

  JWT_ACCESS_SECRET: productionSecret,
  JWT_ACCESS_TTL: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: productionSecret,
  JWT_REFRESH_TTL: Joi.string().default('7d'),

  UPLOAD_DIR: Joi.string().default('./uploads'),

  MAIL_HOST: Joi.string().required(),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().required(),
  ADMIN_ALERT_EMAIL: Joi.string().email({ tlds: false }).required(),

  ADMIN_EMAIL: Joi.string().email({ tlds: false }).optional(),
  ADMIN_PASSWORD: Joi.string()
    .min(8)
    .optional()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.invalid(EXAMPLE_ADMIN_PASSWORD).messages({
        'any.invalid': '{{#label}} still has the .env.example value',
      }),
    }),
});
