# Pizza Delivery API

A REST API for a pizza delivery service. Customers browse **pizzas**, fill a **cart** and place **orders** (delivery or pickup, cash or card, an optional **promo code**); admins manage the menu, ingredients, promo codes and order statuses, and see **analytics**. Users and pizzas are soft-deleted, so order history stays intact. Access is protected with JWT authentication and two roles (`admin`, `user`), see [Authentication](#authentication). Emails (registration, account deletion, critical errors) go through a pluggable notification channel.

**Stack:** Node.js 24, NestJS 12, TypeScript 6 (strict), PostgreSQL 16 with TypeORM 1.x (migrations), Passport JWT + bcrypt (auth), class-validator (validation), nodemailer (email), nestjs-pino (logs), Vitest + unplugin-swc (tests), Swagger (docs), Docker Compose (app + PostgreSQL + Mailpit). AWS and RabbitMQ integration are out of scope.

**API docs (Swagger UI):** <http://localhost:3000/docs> (raw OpenAPI JSON at `/docs-json`; generated from the code by the Swagger CLI plugin).

## Contents

1. [Architecture](#architecture)
2. [Data model](#data-model)
3. [Order state machine](#order-state-machine)
4. [Concurrency and atomicity](#concurrency-and-atomicity)
5. [Indexes and constraints](#indexes-and-constraints)
6. [Authentication](#authentication)
7. [API endpoints](#api-endpoints)
8. [Error format](#error-format)
9. [Environment variables](#environment-variables)
10. [Run with Docker](#run-with-docker)
11. [Run locally](#run-locally)
12. [Tests](#tests)
13. [AI-assisted development](#ai-assisted-development)

## Architecture

The app is a modular monolith (`src/modules/*`). Each module is layered **Controller → Service → Repository**, and each layer only talks to the one below it. Modules talk to each other only through exported services. The rules for AI-assisted work are in [`CLAUDE.md`](CLAUDE.md).

```mermaid
flowchart TD
    Client([HTTP client]) --> Guards["common/guards<br/>JwtAuthGuard, RolesGuard, ThrottlerGuard"]
    Guards --> Pipe["ValidationPipe<br/>class-validator DTOs"]
    Pipe --> Controllers["modules/*/*.controller.ts<br/>routes, DTOs, roles, Swagger"]
    Controllers --> Services["modules/*/*.service.ts<br/>business rules, transactions"]
    Services --> Repos["TypeORM repositories<br/>entities, QueryBuilder, raw SQL"]
    Repos --> DB[(PostgreSQL)]
    Services -.-> Storage["StorageService<br/>local disk"]
    Services -.-> Notify["NotificationService<br/>email channel → SMTP"]
```

### Folder structure

```
src/
  main.ts              bootstrap: global prefix /api, trust proxy, helmet, CORS, Swagger
  app.module.ts        modules, global guards, pipe, interceptor and filter, static /uploads
  common/              guards (JWT, roles), decorators (@Public, @Roles, @CurrentUser), exception filter,
                       pagination, throttling, money helpers, validation decorators
  config/              env validation (Joi)
  database/            data source, migrations, admin seed
  modules/
    auth/              register, login, OAuth2 token for Swagger, refresh, logout, JWT strategy
    users/             profile, password change, account delete, admin user list
    pizzas/            pizzas, ingredients, image upload
    cart/              cart items
    promo-codes/       promo codes
    orders/            checkout, order lists, status changes
    analytics/         top pizza, high-value customers
    storage/           StorageService and its local-disk implementation
    notifications/     NotificationService and the email channel
    health/            GET /api/health
docker/entrypoint.sh   runs migrations, seeds the admin, starts the app (container)
```

### Request lifecycle

Order of processing for a request to `/api/...`:

0. With `TRUST_PROXY` set, Express takes the client IP from `X-Forwarded-For`, so rate limits and logs see the client, not the proxy.
1. `helmet` sets security headers; CORS is enabled only for the origins in `CORS_ORIGINS`.
2. pino logs the request.
3. `JwtAuthGuard` checks the Bearer token on every route without `@Public()` (401). Rejected tokens are counted per IP (429 after 100/min).
4. `RolesGuard` checks `@Roles(Role.ADMIN)` (403).
5. `ThrottlerGuard` applies the rate limits (429). It runs after authentication, so the general limit is counted per user.
6. `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) validates and converts params, query and body. Invalid input stops here with a 400.
7. The controller calls a service and returns the result; `ClassSerializerInterceptor` hides `@Exclude()` fields such as `passwordHash`.
8. `AllExceptionsFilter` turns every error into the JSON [error format](#error-format); a 5xx also sends a critical-error email to the admin.

## Data model

Table and column names are snake_case; ids are UUIDs; timestamps are `timestamptz`. Money is `numeric(10,2)`, converted to numbers by a transformer and calculated through `roundMoney()`.

### User (table `users`)

| Column | Type | Notes |
|---|---|---|
| `email` | varchar(255) | unique among active accounts (partial unique index) |
| `password_hash` | varchar | bcrypt hash (cost 10), never returned |
| `first_name`, `last_name` | varchar(100) | required |
| `role` | enum | `admin` or `user` (default) |
| `refresh_token_hash` | varchar or null | SHA-256 of the current refresh token, never returned |
| `token_version` | int | bumped on logout and password change, never returned |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz or null | soft delete |

### Pizza (table `pizzas`) and Ingredient (table `ingredients`)

| Column | Type | Notes |
|---|---|---|
| `name` | varchar(100) | required |
| `description` | text | up to 2000 characters, default empty |
| `price` | numeric(10,2) | positive, at most 10 000 |
| `image_path` | varchar or null | file key relative to `UPLOAD_DIR`; the API returns `imageUrl` = `/uploads/<key>` |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz or null | soft delete |

Ingredients have a unique `name` (varchar(100)) and are linked to pizzas through the join table `pizza_ingredients`.

### Cart item (table `cart_items`)

| Column | Type | Notes |
|---|---|---|
| `user_id`, `pizza_id` | uuid | one row per user and pizza (unique); deleted with the user or pizza |
| `quantity` | int | 1 to 99 (`CHECK quantity > 0`) |
| `created_at` | timestamptz | |

### Promo code (table `promo_codes`)

| Column | Type | Notes |
|---|---|---|
| `code` | varchar(50) | unique, 3 to 50 letters, digits, `-` or `_`, stored upper case |
| `discount_percent` | int | 1 to 100 (`CHECK`) |
| `valid_from`, `valid_to` | timestamptz | `CHECK valid_to > valid_from`; a code is accepted only inside this period |
| `created_at` | timestamptz | |

### Order (table `orders`) and Order item (table `order_items`)

| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid | the customer (`RESTRICT`: soft delete keeps the history) |
| `status` | enum | `PENDING` (default), `CONFIRMED`, `DELIVERING`, `DELIVERED`, `CANCELLED` |
| `address` | varchar(255) | required |
| `delivery_method` | enum | `DELIVERY` or `PICKUP` |
| `payment_method` | enum | `CASH` or `CARD` |
| `comment` | text | required, may be an empty string |
| `promo_code_id` | uuid or null | `SET NULL` if the code is removed |
| `subtotal`, `discount`, `total` | numeric(10,2) | `total = subtotal - discount` |
| `created_at`, `updated_at` | timestamptz | |

Each order item stores `pizza_id`, `quantity` and a **snapshot** of `pizza_name` and `unit_price` at checkout time, so later price changes or a deleted pizza do not change past orders.

### Soft delete and snapshots

- **Users and pizzas are soft-deleted** (`deleted_at`), so order history and analytics stay correct. The email is unique only among active accounts, so a deleted account's email can register again.
- **Order items keep a snapshot** of the name and price instead of reading the live pizza.
- **Deleted users' orders** stay visible to admins: `GET /users/:id/orders` works for soft-deleted accounts too.

## Order state machine

```mermaid
stateDiagram-v2
    [*] --> PENDING: checkout
    PENDING --> CONFIRMED
    CONFIRMED --> DELIVERING
    DELIVERING --> DELIVERED
    PENDING --> CANCELLED
    CONFIRMED --> CANCELLED
    DELIVERING --> CANCELLED
    DELIVERED --> [*]
    CANCELLED --> [*]
```

- Only admins change the status (`PATCH /orders/:id/status`). Any other transition is 400. The rules live in `ORDER_STATUS_TRANSITIONS` (`src/modules/orders/order.enums.ts`).
- "Current" orders (`GET /orders?current=true`) are `PENDING`, `CONFIRMED` and `DELIVERING`.
- Cancelled orders are left out of analytics.

## Concurrency and atomicity

| Operation | Rows touched | How it is made safe |
|---|---|---|
| checkout | cart items + order + order items | transaction; cart rows locked `FOR UPDATE OF cart_items`; a second parallel checkout sees an empty cart; 409 if the cart changed |
| status change | order | compare-and-set `UPDATE ... WHERE status = <checked status>`; 409 if another admin changed it first |
| add to cart | cart item | one `INSERT ... SELECT FROM pizzas ... FOR SHARE ON CONFLICT DO UPDATE` |
| pizza delete | carts + pizza + image file | transaction holding the pizza row lock `FOR UPDATE`; rolled back if the file cannot be deleted |
| image upload | pizza + image file | transaction holding the pizza row lock; new file removed on failure, old file removed after commit |
| refresh token | user | compare-and-set `UPDATE ... WHERE refresh_token_hash = <old>` |
| logout / password change | user | `token_version = token_version + 1` in SQL |

**Checkout.** The cart rows are read `FOR UPDATE`, so a parallel quantity change either lands before the order or waits for it. The order, its items (with price snapshots) and the cart cleanup run in one transaction. If fewer cart rows are deleted than were read, the transaction rolls back with 409 instead of creating an order for a stale cart.

**Pizza delete.** In one transaction: lock the pizza, remove it from carts, clear `image_path`, soft-delete the pizza, then delete the file. If the file cannot be deleted (permissions, I/O error), every DB change is rolled back and the API returns 500. A file that is already missing counts as deleted, so a lost file can never make a pizza undeletable. Known limit: the file system is not transactional, so if the COMMIT itself fails after the file was deleted, the pizza stays active without its image (a re-upload fixes it).

**Cart and delete.** Adding to the cart takes a `FOR SHARE` lock on the pizza and deleting it takes `FOR UPDATE`, so an add and a delete running at the same time are serialized and never leave a cart item of a deleted pizza. Parallel adds of the same pizza neither fail nor lose quantity.

## Indexes and constraints

Created by the migrations in `src/database/migrations` (`synchronize` is never used).

| Table | Index / constraint | Serves |
|---|---|---|
| users | `UQ_users_email_active` unique on `email` where `deleted_at IS NULL` | one active account per email (409) |
| ingredients | unique `name` | duplicate ingredient protection (409) |
| promo_codes | unique `code`; `CHECK discount_percent BETWEEN 1 AND 100`; `CHECK valid_to > valid_from` | duplicate codes (409), valid data |
| cart_items | unique `(user_id, pizza_id)`; `CHECK quantity > 0` | the upsert in "add to cart" |
| orders | `IDX_orders_user_id` | a user's orders |
| orders | `IDX_orders_created_at` | order lists (newest first), the analytics month range |
| pizza_ingredients | `pizza_id`, `ingredient_id` | the many-to-many join |

Pagination always ends the sort with a unique column (`id`), so pages never repeat or skip rows with equal names.

## Authentication

Every `/api` endpoint needs a JWT in the `Authorization: Bearer <token>` header, except `/auth/register`, `/auth/login`, `/auth/token`, `/auth/refresh` and `/health`. Pizza images under `/uploads/*` are public on purpose (`<img src>` cannot send a token, and images are not sensitive; file names are random UUIDs).

```bash
curl -X POST localhost:3000/api/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"anna@example.com","password":"Passw0rd!","firstName":"Anna","lastName":"Smith"}'
TOKEN=$(curl -s -X POST localhost:3000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"anna@example.com","password":"Passw0rd!"}' | jq -r .accessToken)
curl localhost:3000/api/pizzas -H "Authorization: Bearer $TOKEN"
```

In Swagger UI, press **Authorize** and use either scheme:
- **password (OAuth2):** the email as *username* and the password. Swagger gets the token from `POST /api/auth/token` (OAuth2 password grant) and sends it as `Bearer`.
- **bearer:** paste the `accessToken` from `POST /api/auth/login`.

- **Passwords**: 8 characters to 72 **bytes** in UTF-8 (bcrypt ignores anything after byte 72). Stored as a bcrypt hash. An unknown email still costs one bcrypt compare, so timing does not reveal whether an account exists.
- **Tokens**: an access token (`JWT_ACCESS_TTL`, default 15 min) and a refresh token (`JWT_REFRESH_TTL`, default 7 days). `POST /auth/refresh` rotates the refresh token: it works exactly once, even under parallel requests. One refresh token is stored per user, so logging in on a new device ends the previous session (a deliberate single-session design).
- **Revocation**: each user has a `token_version`, put into every access token and checked on each request. Logout and password change increment it in SQL, so stolen access tokens stop working immediately. The user is loaded on every request, so a deleted user gets 401 at once.
- **Rate limits**: 100 requests/min per signed-in user (per IP for anonymous requests). Register, login and token have a second limit of 10/min per IP **+ email**: it stops password guessing on one account without locking out everyone behind a shared IP. Requests with a missing, invalid or revoked token are counted by the guard itself, 100/min per IP, then 429. Behind a reverse proxy set `TRUST_PROXY`; never without one, as clients could then fake their IP.

### Roles

| | `admin` | `user` |
|---|---|---|
| Browse pizzas and ingredients | yes | yes |
| Create, edit, delete pizzas and ingredients, upload images | yes | 403 |
| Own cart, checkout, own orders | yes | yes |
| All orders, status changes | yes | 403 |
| Promo codes (create, list) | yes | 403; users apply a code at checkout |
| User list and a user's orders | yes | 403 |
| Analytics | yes | 403 |
| Own profile, password, account delete | yes | yes |

Registration always creates a `user`. The first admin is created by the seed (see below).

### First admin

On every container start (and with `npm run seed` locally) the seed creates the admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` if it does not exist. The `.env.example` values (`change-me-*` secrets, `Admin123!`) are accepted only for local development: with `NODE_ENV=production` both the seed and the app refuse to start with them.

## API endpoints

Base path: `/api`. Lists (users, pizzas, orders) accept `page` (1–1000000, default 1) and `limit` (1–100, default 20) and return `{ items, meta }`. Full request and response schemas are in Swagger UI.

### Auth

| Method | Path | Description |
|---|---|---|
| POST | `/auth/register` | Public. Body `{ email, password, firstName, lastName }`. 409 if the email is taken |
| POST | `/auth/login` | Public. Returns `{ accessToken, refreshToken }` |
| POST | `/auth/token` | Public. OAuth2 password grant for Swagger UI |
| POST | `/auth/refresh` | Public. Body `{ refreshToken }`. Rotates both tokens |
| POST | `/auth/logout` | Revokes the refresh token and every access token |

### Profile and users

| Method | Path | Description |
|---|---|---|
| GET | `/users/me` | The current user |
| PATCH | `/users/me` | Edit first and last name |
| PATCH | `/users/me/password` | Body `{ currentPassword, newPassword }`. A wrong current password is 400. Logs out everywhere |
| DELETE | `/users/me` | Soft-delete the account (orders stay); a goodbye email is sent |
| GET | `/users` | Admin. List, `search` by first or last name |
| GET | `/users/:id` | Admin. One user |
| GET | `/users/:id/orders` | Admin. Orders of a user, also of a deleted one |

### Pizzas and ingredients

| Method | Path | Description |
|---|---|---|
| GET | `/pizzas`, `/pizzas/:id` | List and details |
| POST | `/pizzas` | Admin. Body `{ name, description?, price, ingredientIds? }` (201) |
| PATCH | `/pizzas/:id` | Admin. Partial update |
| POST | `/pizzas/:id/image` | Admin. Multipart field `image`: JPEG, PNG or WEBP (checked by magic bytes), at most 5 MB |
| DELETE | `/pizzas/:id` | Admin. Soft delete; removes it from carts and deletes the image |
| GET | `/ingredients` | List |
| POST, PATCH, DELETE | `/ingredients`, `/ingredients/:id` | Admin. 409 on a duplicate name |

### Cart

| Method | Path | Description |
|---|---|---|
| GET | `/cart` | Items, total quantity and total price |
| POST | `/cart/items` | Body `{ pizzaId, quantity }`; adds to the existing quantity |
| PATCH | `/cart/items/:pizzaId` | Body `{ quantity }` (1–99) |
| DELETE | `/cart/items/:pizzaId` | Remove the pizza from the cart |

### Promo codes and orders

| Method | Path | Description |
|---|---|---|
| POST | `/promo-codes` | Admin. Body `{ code, discountPercent, validFrom, validTo }` |
| GET | `/promo-codes` | Admin. List |
| POST | `/orders` | Checkout. Body `{ address, deliveryMethod, paymentMethod, comment, promoCode? }` (201) |
| GET | `/orders/my` | Own orders |
| GET | `/orders/:id` | One order: own, or any for an admin (another user's order is 404) |
| GET | `/orders` | Admin. `current=true` or `status=` (not both; 400 if combined) |
| PATCH | `/orders/:id/status` | Admin. Body `{ status }`, see [Order state machine](#order-state-machine) |

### Analytics and other

| Method | Path | Description |
|---|---|---|
| GET | `/analytics/top-pizza?month=YYYY-MM` | Admin. The most ordered pizza of the month (by quantity, non-cancelled orders; month bounds in UTC; ties: more orders, then the smaller pizza id) |
| GET | `/analytics/high-value-customers` | Admin. Users with at least 3 non-cancelled orders whose average order value is at least the overall average (one SQL statement with CTEs, so the reported average is the threshold that was applied; deleted accounts count toward the average but are not listed) |
| GET | `/health` | `{ "status": "ok" }`. Used by the Docker health check |
| GET | `/docs`, `/docs-json` | Swagger UI and the OpenAPI document |

## Error format

Every error uses the same shape:

```json
{ "statusCode": 400, "error": "BAD REQUEST", "message": ["price must be a positive number"], "path": "/api/pizzas", "timestamp": "2026-12-15T10:00:00.000Z" }
```

| Status | When |
|---|---|
| 400 | validation failed, business rule broken (empty cart, invalid promo code, forbidden status transition), no image file sent, or text PostgreSQL cannot store (a NUL byte) |
| 401 | missing, invalid, expired or revoked token, or wrong login credentials |
| 403 | wrong role |
| 404 | entity not found |
| 409 | duplicate email, promo code or ingredient; cart changed during checkout; order status changed concurrently |
| 413 | image larger than 5 MB |
| 429 | too many requests (rate limit), also after too many requests with an invalid token |
| 500 | unexpected error; an alert email is sent to `ADMIN_ALERT_EMAIL` |

Identical critical alerts (same route template, e.g. `GET /api/pizzas/:id`, and message) are sent once per 5 minutes, at most 20 different alerts per window, so an error storm does not flood the admin mailbox. On a 5xx only the error name, message, SQLSTATE code and stack are logged: a database error's SQL parameters (emails, password and token hashes) never reach the logs. Recipient addresses are not logged.

## Environment variables

Validated at start-up with Joi (`src/config/env.validation.ts`). The app refuses to start with an invalid config, and in production also with the `.env.example` placeholder secrets or admin password. `.env.example` lists every variable.

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | no | `3000` | HTTP port |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | yes | `.env.example`: `localhost`, `5432`, `pizza`, `pizza`, `pizza` | PostgreSQL connection |
| `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL` | secret: yes | –, `15m` | access token secret (`change-me-*` is refused in production) and lifetime |
| `JWT_REFRESH_SECRET`, `JWT_REFRESH_TTL` | secret: yes | –, `7d` | refresh token secret and lifetime |
| `UPLOAD_DIR` | no | `./uploads` | folder for pizza images |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | yes | `.env.example`: `localhost`, `1025` | SMTP settings |
| `ADMIN_ALERT_EMAIL` | yes | `.env.example`: `alerts@pizza.local` | receives critical-error emails |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | yes | `.env.example`: `admin@pizza.local`, `Admin123!` | the seeded administrator (the example password is refused in production) |
| `CORS_ORIGINS` | no | empty | comma-separated origins allowed by CORS (empty = CORS off) |
| `SWAGGER_ENABLED` | no | `true` | serve Swagger UI at `/docs` |
| `TRUST_PROXY` | no | empty | Express `trust proxy` behind a reverse proxy: `1` (hops), `true` or trusted addresses; empty = off |

## Run with Docker

Requires Docker with Compose v2.

```bash
cp .env.example .env
# The container runs with NODE_ENV=production, which refuses the .env.example placeholders:
# set JWT_ACCESS_SECRET, JWT_REFRESH_SECRET (random, 16+ chars) and ADMIN_PASSWORD in .env, e.g.
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
docker compose up --build
```

| Service | URL |
|---|---|
| API | http://localhost:3000/api |
| Swagger UI | http://localhost:3000/docs (JSON: `/docs-json`) |
| Mailpit (emails) | http://localhost:8025 |
| PostgreSQL | localhost:5432 (`pizza` / `pizza`) |

What compose sets up:

- **postgres** (`postgres:16-alpine`) keeps its data in the `pgdata` volume and has a `pg_isready` health check.
- **mailpit** catches every email (web UI on port 8025, SMTP on 1025).
- **app** is built from the multi-stage `Dockerfile`: the `node:24-alpine` runtime stage has only production dependencies and `dist/`, and runs as the non-root `node` user. It starts after PostgreSQL is healthy; `docker/entrypoint.sh` runs the migrations, seeds the admin and starts the app. Images are stored in the `uploads` volume. A health check calls `/api/health`.
- PostgreSQL and Mailpit are published on `127.0.0.1` only, so they are not reachable from other machines.

## Run locally

Requires Node.js 24 and Docker (for PostgreSQL and Mailpit).

```bash
npm install
cp .env.example .env
docker compose up -d postgres mailpit
npm run migration:run
npm run seed
npm run start:dev
```

| Script | Purpose |
|---|---|
| `npm run start:dev` | dev server with watch |
| `npm test` | unit tests (Vitest) |
| `npm run test:cov` | tests with coverage |
| `npm run lint` | ESLint |
| `npm run build` | compile to `dist/` |
| `npm run migration:generate -- src/database/migrations/<Name>` | generate a migration from entity changes |
| `npm run migration:run` / `migration:revert` | apply / roll back migrations |
| `npm run seed` | create the admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` |

## Tests

```bash
npm test          # all unit tests
npm run test:cov  # with coverage
```

The unit tests (Vitest) construct each service directly with mocked repositories (`vi.fn()`). They cover the shopping cart (required: view, add, change quantity, remove, plus quantity validation), checkout (including the double-submit race and cart row locks), admin order filters, order status compare-and-set, pizza deletion and image upload (row lock, rollback, no orphan files), promo-code rules, analytics, admin access to orders of deleted users, auth (token revocation, timing-safe login), password change, idempotent file deletion, alert throttling, DTO validation (including the 72-byte password limit), production env checks, Swagger common responses and the error-mapping filter.

Result of the last run:

```text
 Test Files  16 passed (16)
      Tests  117 passed (117)
```

## AI-assisted development

The project was built with Claude Code:
- [`CLAUDE.md`](CLAUDE.md) holds the context and rules for the AI.
- `.claude/settings.json` holds the permissions.
- `.claude/skills/` contains the project skills (`nest-feature-module`, `typeorm-migration`).
- `.mcp.json` registers a PostgreSQL MCP server ([Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp)) so Claude can inspect the dev database: schema, data, `EXPLAIN` plans, index advice. It runs in Docker in `--access-mode=restricted` (read-only transactions), and connects to the compose `postgres` on `localhost:5432` with the `DB_*` variables from the shell, falling back to the dev defaults (`pizza`/`pizza`/`pizza`). Start the database first (`docker compose up -d postgres`); Claude Code asks once to approve the server. Point it only at a dev database: query results go to the model.

The workflow followed the superpowers skills: brainstorming → design → plan → TDD execution → code review → fixes.
