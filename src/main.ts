import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { SWAGGER_PASSWORD_AUTH } from './common/decorators/api-auth.decorator';
import { addCommonErrorResponses } from './common/swagger/common-responses';
import { parseTrustProxy } from './common/throttling/throttling';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();

  // Behind a reverse proxy, take the client IP from X-Forwarded-For (rate limits, logs).
  // Only enable it when a trusted proxy is really in front: otherwise clients can spoof the IP.
  const trustProxy = parseTrustProxy(config.get<string>('TRUST_PROXY', ''));
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  // Security headers. (Pizza images are served by S3/CloudFront, not by this app.)
  app.use(helmet());

  const corsOrigins = config
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.length) {
    app.enableCors({ origin: corsOrigins });
  }

  if (config.get<boolean>('SWAGGER_ENABLED', true)) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Pizza Delivery API')
      .setDescription(
        'REST API of the pizza delivery service. Press "Authorize" and either log in with ' +
          'email + password ("password" scheme) or paste an access token from POST /auth/login ' +
          '("bearer" scheme). Tokens are issued by AWS Cognito (locally: cognito-local). ' +
          'Errors share the ErrorResponseDto shape.',
      )
      .setVersion('1.0')
      // Relative URL: "Try it out" works on any host and port the API is published on.
      .addServer('/api')
      .addBearerAuth()
      .addOAuth2(
        {
          type: 'oauth2',
          description: 'Log in with your email (username) and password',
          flows: { password: { tokenUrl: '/api/auth/token', scopes: {} } },
        },
        SWAGGER_PASSWORD_AUTH,
      )
      .build();
    const document = addCommonErrorResponses(
      SwaggerModule.createDocument(app, swaggerConfig, { ignoreGlobalPrefix: true }),
    );
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs-json' });
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  app.get(Logger).log(`Application started on http://localhost:${port} (Swagger: /docs)`);
}

void bootstrap();
