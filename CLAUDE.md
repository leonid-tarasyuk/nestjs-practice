# CLAUDE.md

Context and rules for Claude when working on this repository.

## Project

A backend for a pizza delivery service, built as an internship task. The requirements are in `TASK.md`, sections 1–17. The AWS and RabbitMQ sections are **out of scope**. The design decisions are recorded in `README.md` ("Design notes"); keep them up to date when a decision changes.

**Stack:** NestJS 12, TypeScript 6 (strict, `module: nodenext`), PostgreSQL 16, TypeORM 1.x, passport-jwt, class-validator, nestjs-pino, nodemailer, Vitest + unplugin-swc, Docker Compose (postgres, mailpit, app).

## Commands

```bash
npm run start:dev           # dev server with watch (needs postgres + mailpit: docker compose up -d postgres mailpit)
npm test                    # Vitest unit tests
npm run lint                # ESLint
npm run build               # compile to dist/
npm run migration:generate -- src/database/migrations/<Name>   # after changing entities
npm run migration:run       # apply migrations
npm run seed                # create the admin from ADMIN_EMAIL / ADMIN_PASSWORD
docker compose up --build   # full stack: API :3000, Swagger :3000/docs, Mailpit :8025
```

## Architecture rules

This is a modular monolith in `src/modules/<feature>`. Each module is layered **Controller → Service → Repository**.

- **Controllers** handle HTTP only: routes, DTOs, `@Roles`, Swagger decorators. They contain no business logic.
- **Services** hold the business logic and transactions (`dataSource.transaction(async (manager) => ...)`). Services are what we unit-test.
- A module uses another module only through its **exported service**. It never injects another module's repository. The one exception is a multi-table transaction, which may touch another module's entity through the transaction's `EntityManager`; see `PizzasService.remove` and `UsersService.remove`.
- Cross-cutting concerns live in `src/common` and are registered globally in `AppModule`:
  - `ThrottlerGuard` (config in `common/throttling`): 100 requests/min per user (per IP when anonymous); routes taking email + password add `@CredentialsThrottle()` for 10/min per IP + email. It runs after `JwtAuthGuard` so `req.user` is known. `TRUST_PROXY` sets Express `trust proxy` behind a reverse proxy.
  - `JwtAuthGuard`: every route is protected unless it has `@Public()`. Rejected tokens are counted per IP (429 after 100/min). Access tokens carry `ver` = `users.token_version`; bump it (`UsersService.revokeSessions`) to revoke all sessions.
  - `RolesGuard` with `@Roles(Role.ADMIN)`.
  - `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).
  - `ClassSerializerInterceptor`: use `@Exclude()` to hide fields such as `passwordHash`, together with `@ApiHideProperty()` (the Swagger CLI plugin otherwise documents the field). Relations the API never loads get `@ApiHideProperty()` too.
  - `AllExceptionsFilter`: uniform error body; a 5xx sends a critical-error notification keyed by the route template. Never log a `QueryFailedError` whole: its parameters hold personal data.
- Extension points:
  - `StorageService` (abstract) is bound to `LocalStorageService`.
  - `NotificationService` dispatches to every `NotificationChannel` registered under `NOTIFICATION_CHANNELS`.

  New backends (S3, Slack, a broker) are added as new implementations. Business code does not change.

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

The superpowers plugin skills used during development are `brainstorming`, `writing-plans`, `executing-plans`, `test-driven-development` and `verification-before-completion`.
