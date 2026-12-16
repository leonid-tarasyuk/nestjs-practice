# CLAUDE.md

Context and rules for Claude when working on this repository.

## Project

A backend for a pizza delivery service, built as an internship task. Authentication runs on **AWS Cognito** and pizza images on **AWS S3** (locally: `cognito-local` and moto in docker compose). Emails are sent by a separate microservice, `notification-service/`, which consumes events the API publishes to **RabbitMQ**. The design decisions are recorded in `README.md` ("Design notes"); keep them up to date when a decision changes.

**Stack:** NestJS 12, TypeScript 6 (strict, `module: nodenext`), PostgreSQL 16, TypeORM 1.x, AWS SDK v3 (`client-cognito-identity-provider`, `client-s3`), aws-jwt-verify, class-validator, nestjs-pino, `@nestjs/microservices` (RabbitMQ), Vitest + unplugin-swc, Docker Compose (postgres, mailpit, moto, cognito-local, aws-init, rabbitmq, notification-service, app). `notification-service/` adds nodemailer.

## Commands

```bash
npm run start:dev           # dev server with watch (needs: docker compose up -d postgres mailpit moto cognito-local aws-init rabbitmq notification-service)
npm test                    # Vitest unit tests
npm run lint                # ESLint
npm run build               # compile to dist/
npm run migration:generate -- src/database/migrations/<Name>   # after changing entities
npm run migration:run       # apply migrations
npm run seed                # create the admin (Cognito + DB) from ADMIN_EMAIL / ADMIN_PASSWORD
docker compose up --build   # full stack: API :3000, Swagger :3000/docs, Mailpit :8025, moto :5000, cognito-local :9229, RabbitMQ UI :15672
cd notification-service && npm test   # the microservice has its own package: npm install / test / lint / build / start:dev there; npm run dlq:replay moves dead letters back
```

## Architecture rules

This is a modular monolith in `src/modules/<feature>`. Each module is layered **Controller → Service → Repository**.

- **Controllers** handle HTTP only: routes, DTOs, `@Roles`, Swagger decorators. They contain no business logic.
- **Services** hold the business logic and transactions (`dataSource.transaction(async (manager) => ...)`). Services are what we unit-test.
- A module uses another module only through its **exported service**. It never injects another module's repository. The one exception is a multi-table transaction, which may touch another module's entity through the transaction's `EntityManager`; see `PizzasService.remove` and `UsersService.remove`.
- Cross-cutting concerns live in `src/common` and are registered globally in `AppModule`:
  - `ThrottlerGuard` (config in `common/throttling`): 100 requests/min per user (per IP when anonymous); routes that check a password add `@CredentialsThrottle()` for 10/min per IP + email (per user when the body has no email, e.g. password change). It runs after `JwtAuthGuard` so `req.user` is known. `TRUST_PROXY` sets Express `trust proxy` behind a reverse proxy.
  - `JwtAuthGuard`: every route is protected unless it has `@Public()`. It verifies Cognito access tokens (`CognitoTokenVerifier`) and loads the user by `cognito_sub`. Rejected tokens are counted per IP (429 after 100/min). `UsersService.revokeSessions` sets `sessions_revoked_at` and clears `refresh_token_hash`: tokens with an older `auth_time` are rejected (`isSessionRevoked`).
  - `RolesGuard` with `@Roles(Role.ADMIN)`.
  - `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).
  - `ClassSerializerInterceptor`: use `@Exclude()` to hide fields such as `passwordHash`, together with `@ApiHideProperty()` (the Swagger CLI plugin otherwise documents the field). Relations the API never loads get `@ApiHideProperty()` too.
  - `AllExceptionsFilter`: uniform error body; a 5xx sends a critical-error notification keyed by the route template. Never log a `QueryFailedError` whole: its parameters hold personal data.
- Extension points:
  - `StorageService` (abstract) is bound to `S3StorageService`.
  - All Cognito calls go through `CognitoService` (global `CognitoModule`); business code never uses the AWS SDK directly. Local vs AWS differs only by env (`AWS_*_ENDPOINT`), never by code branches.
  - Notifications: the API's `NotificationService.notify(event)` only publishes to RabbitMQ (fire-and-forget, never blocks a request). Rendering, alert throttling and the `NotificationChannel`s (registered under `NOTIFICATION_CHANNELS`) live in `notification-service/`. The event contract `notification-events.ts` exists in both packages and must stay identical (a test checks it): change both together.

  New backends (CloudFront, a Slack channel in notification-service) are added as new implementations. Business code does not change.

## Conventions

- **DTOs:** use class-validator decorators. Document fields with JSDoc (`/** ... @example ... */`); the Swagger CLI plugin reads those comments. Annotate every endpoint with `@ApiOperation` and its route-specific error responses (`ErrorResponseDto`); the generic 400 and 429 are added by `addCommonErrorResponses` in `main.ts`.
- **Lists:** paginate with `PaginationQueryDto` plus `paginate()`, and document the response as `PaginatedDto(Entity)`.
- **Money:** `numeric(10,2)` columns with `decimalTransformer`, and arithmetic through `roundMoney()`.
- **Database naming:** snake_case table and column names via `@Column({ name })`, camelCase properties.
- **Schema changes:** **never use `synchronize`**. Every entity change needs a generated migration that someone has reviewed.
- **Soft delete:** users and pizzas are soft-deleted (`@DeleteDateColumn`). Order items store a snapshot of the pizza name and price.
- **Logging:** use `new Logger(ClassName.name)` for business events (info) and errors. pino handles HTTP request logs.
- **Tests:** `*.spec.ts` next to the service. Mock repositories with `vi.fn()` and construct the service directly. Write the test first and watch it fail (TDD).

## MCP

`.mcp.json` provides the `postgres` MCP server (read-only, dev database only). Use it to check the real schema after a migration, look at data while debugging, or `EXPLAIN` a query. Schema changes still go through migrations, never through MCP.

## Skills in this repo

- `.claude/skills/nest-feature-module`: the checklist for adding a new feature module in this project's style.
- `.claude/skills/typeorm-migration`: how to generate, review, run and revert migrations.
