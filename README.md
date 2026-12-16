# Pizza Delivery API

A backend for a pizza delivery service, built with **NestJS + PostgreSQL + TypeORM**. Requirements are in [`TASK.md`](TASK.md) (sections 1–17); the AWS and RabbitMQ sections are out of scope. The design decisions are summarised under [Design notes](#architecture) below.

## Features

- **Auth:** registration and login by email/password. JWT access token (15 min) plus refresh token (7 days) with rotation. Logout and password change revoke the refresh token **and** every access token already issued. Roles `admin` and `user` are enforced by global guards. Login and registration are rate limited (10 attempts/min per IP + email).
- **Pizzas:** list and details for everyone. Admins can create, edit, delete pizzas, manage ingredients and upload an image (JPEG/PNG/WEBP, ≤ 5 MB, type checked by magic bytes).
- **Cart:** add, view, change quantity (1–99), remove.
- **Promo codes:** admins create codes with a validity period; users apply them at checkout.
- **Orders:**
  - Users check out with address, delivery method (`DELIVERY`/`PICKUP`), payment method (`CASH`/`CARD`), a comment (required; may be an empty string) and an optional promo code.
  - Users can view their own orders and statuses.
  - Admins can view all orders or only current ones, and change status: `PENDING → CONFIRMED → DELIVERING → DELIVERED`, or `CANCELLED`.
- **Users:**
  - Admins can list and search users by first/last name and view a user's orders.
  - Users can edit their profile, change their password and delete their account.
- **Pagination** for user, pizza and order lists: `?page=1&limit=20` (`page` 1–1000000, `limit` 1–100), returning `{ items, meta }`.
- **Transactions:**
  - Checkout creates the order, snapshots prices and clears the cart atomically.
  - Deleting a pizza rolls back every DB change if the image file cannot be deleted.
- **Analytics:** the most ordered pizza of a month, and customers with a high average order value.
- **Email notifications** via a pluggable channel system: registration, account deletion, and critical (5xx) errors to the admin (identical alerts at most once per 5 minutes). They go to Mailpit in Docker.
- **Logging:** structured JSON logs (pino) for HTTP requests, business events and errors.
- **Swagger** at `/docs` (can be turned off with `SWAGGER_ENABLED=false`).
- **Security:** helmet headers, rate limiting (100 requests/min per user, or per IP for anonymous requests; 10/min per IP + email on register/login/token), optional CORS whitelist (`CORS_ORIGINS`).
- **Health check:** `GET /api/health` (used by the Docker healthcheck).

## Quick start (Docker)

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

PostgreSQL and Mailpit are published on `127.0.0.1` only, so they are not reachable from other machines.

On start, the app container runs migrations and seeds an administrator from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. The `.env.example` values (`change-me-*` secrets, `Admin123!`) are accepted only for local development; with `NODE_ENV=production` both the seed and the app refuse to start with them.

To try it out, click **Authorize** in Swagger and use either scheme:
- **password (OAuth2):** enter the email as *username* and the password, then click *Authorize*. Swagger gets the token from `POST /api/auth/token` (OAuth2 password grant) and sends it as `Bearer` automatically.
- **bearer:** call `POST /api/auth/login` and paste the returned `accessToken`.

## Local development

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
| `npm test` | unit tests (Vitest) |
| `npm run test:cov` | tests with coverage |
| `npm run lint` | ESLint |
| `npm run build` | compile to `dist/` |
| `npm run migration:generate -- src/database/migrations/<Name>` | generate a migration from entity changes |
| `npm run migration:run` / `migration:revert` | apply / roll back migrations |

## Environment variables

| Variable | Description | Default (`.env.example`) |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | PostgreSQL connection | `localhost`, `5432`, `pizza`, `pizza`, `pizza` |
| `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL` | access token secret (`change-me-*` is refused in production) / lifetime | –, `15m` |
| `JWT_REFRESH_SECRET`, `JWT_REFRESH_TTL` | refresh token secret / lifetime | –, `7d` |
| `UPLOAD_DIR` | folder for pizza images | `./uploads` |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | SMTP settings | `localhost`, `1025` |
| `ADMIN_ALERT_EMAIL` | receives critical-error emails | `alerts@pizza.local` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | seeded administrator (the example password is refused in production) | `admin@pizza.local`, `Admin123!` |
| `CORS_ORIGINS` | comma-separated origins allowed by CORS (empty = CORS off) | empty |
| `SWAGGER_ENABLED` | serve Swagger UI at `/docs` | `true` |
| `TRUST_PROXY` | Express `trust proxy` when a reverse proxy is in front: `1` (hops), `true` or trusted addresses; empty = off | empty |

Every variable is validated on startup with Joi. The app refuses to start with an invalid config, and in production also with the `.env.example` placeholder secrets or admin password.

## API overview

All routes are prefixed with `/api`. Routes other than `/auth/register`, `/auth/login`, `/auth/token`, `/auth/refresh` and `/health` need `Authorization: Bearer <accessToken>`. Pizza images under `/uploads/*` are public on purpose (see Design notes).

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/token`, `POST /auth/refresh`, `POST /auth/logout` |
| Profile | `GET /users/me`, `PATCH /users/me`, `PATCH /users/me/password`, `DELETE /users/me` |
| Users [admin] | `GET /users?search=&page=&limit=`, `GET /users/:id`, `GET /users/:id/orders` |
| Pizzas | `GET /pizzas`, `GET /pizzas/:id`; [admin] `POST /pizzas`, `PATCH /pizzas/:id`, `POST /pizzas/:id/image`, `DELETE /pizzas/:id` |
| Ingredients | `GET /ingredients`; [admin] `POST`, `PATCH /:id`, `DELETE /:id` |
| Cart | `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:pizzaId`, `DELETE /cart/items/:pizzaId` |
| Promo codes [admin] | `POST /promo-codes`, `GET /promo-codes` |
| Orders | `POST /orders`, `GET /orders/my`, `GET /orders/:id`; [admin] `GET /orders?current=true` or `GET /orders?status=` (not both), `PATCH /orders/:id/status` |
| Analytics [admin] | `GET /analytics/top-pizza?month=YYYY-MM`, `GET /analytics/high-value-customers` |

Errors always have the same shape:

```json
{ "statusCode": 400, "error": "BAD REQUEST", "message": ["price must be a positive number"], "path": "/api/pizzas", "timestamp": "2026-12-15T10:00:00.000Z" }
```

Status codes:

| Code | Meaning |
|---|---|
| 400 | validation failed, business rule broken, no image file sent, or text with characters PostgreSQL cannot store (a NUL byte) |
| 401 | missing, invalid, expired or revoked token, or wrong login credentials |
| 403 | wrong role |
| 404 | entity not found |
| 409 | duplicate email, promo code or ingredient; cart changed during checkout; order status changed concurrently |
| 413 | image larger than 5 MB |
| 429 | too many requests (rate limit), also after too many requests with an invalid token |
| 500 | unexpected error; an alert email is sent |

## Architecture

The app is a modular monolith (`src/modules/*`). Each module is layered **Controller → Service → Repository**:
- **Controllers** handle HTTP only.
- **Services** contain the business logic and transactions.

Modules talk to each other only through exported services. The rules for AI-assisted work are in [`CLAUDE.md`](CLAUDE.md).

```
src/
  common/     guards (JWT, roles), decorators (@Public, @Roles, @CurrentUser), exception filter, pagination
  config/     env validation
  database/   data source, migrations, admin seed
  modules/    auth, users, pizzas (+ingredients), cart, promo-codes, orders, analytics, storage, notifications
```

Design notes:
- **Soft delete.** Users and pizzas get a `deleted_at` timestamp instead of being removed, so order history and analytics stay correct. Order items store a snapshot of the pizza name and price. The email is unique only among active accounts (a partial unique index).
- **Pizza delete transaction.** In one DB transaction: remove the pizza from carts, clear `image_path`, soft-delete the pizza, then delete the file. If the file cannot be deleted (permissions, I/O error), the transaction throws, every DB change is rolled back and the API returns 500. A file that is already missing counts as deleted, so a lost file can never make a pizza undeletable. Known limit: the file system is not transactional, so if the COMMIT itself fails after the file was deleted, the pizza stays active without its image (a re-upload fixes it). Making it fully atomic would need a two-phase scheme (rename to a trash name before COMMIT, delete after); for a local disk this rare case is accepted.
- **Analytics:**
  - The top pizza is calculated with QueryBuilder over non-cancelled orders of the month. Month bounds are in **UTC**. Ties are broken by the number of orders, then by pizza id, so the answer is deterministic.
  - High-value customers use one raw SQL statement with CTEs, so the reported overall average is exactly the threshold that was applied (one snapshot). The overall average is the mean of the per-user average order values of **all** users with at least one non-cancelled order; a user is listed if they have ≥ 3 non-cancelled orders and their average is ≥ that overall average. Deleted accounts count toward the overall average (their orders are real history) but are not listed.
- **Notifications.** `NotificationService` sends each event to every registered `NotificationChannel`. Email is the only channel today. Failures are logged and never break the request. Identical critical alerts (same route template, e.g. `GET /api/pizzas/:id`, and message) are sent once per 5 minutes, and at most 20 different alerts per window, so an error storm does not flood the admin mailbox; ids and query strings cannot multiply the emails. Recipient addresses are not logged. On a 5xx only the error name, message, SQLSTATE code and stack are logged: a database error's SQL parameters (emails, password and token hashes) never reach the logs.
- **Storage.** `StorageService` is an abstraction; the current implementation writes to the local disk.
- **Public images.** `/uploads/*` is served without authentication on purpose: images are embedded with `<img src>`, which cannot send a Bearer token, and they are not sensitive. File names are random UUIDs.
- **Token revocation.** Each user has a `token_version`; it is put into every access token and checked on each request. Logout and password change increment it atomically in SQL (`token_version + 1`), so stolen access tokens stop working immediately and concurrent requests cannot lose an increment. Refresh-token rotation is a compare-and-set `UPDATE ... WHERE refresh_token_hash = <old>`, so a refresh token works exactly once even under parallel requests. One refresh token is stored per user, so logging in on a new device ends the previous session (a deliberate single-session design).
- **Image upload.** The upload runs in a transaction holding the pizza row lock (`FOR UPDATE`), like delete: parallel uploads and a parallel delete are serialized, a deleted pizza gets 404 and no file, the new file is removed if the transaction fails, and the old file is removed only after commit.
- **Checkout and order status.** Checkout reads the cart rows `FOR UPDATE OF cart_items`, so a parallel quantity change either lands before the order or waits for it; a second parallel checkout then sees an empty cart. A status change is a compare-and-set `UPDATE ... WHERE status = <checked status>`; if another admin changed it first, the API returns 409 instead of applying a forbidden transition.
- **Passwords** are limited to 72 **bytes** in UTF-8 (bcrypt ignores anything after byte 72), not 72 characters.
- **Pagination** always ends the sort with a unique column (`id`), so pages never repeat or skip rows with equal names.
- **Deleted users' orders.** `GET /users/:id/orders` works for soft-deleted accounts too: their order history is kept.
- **Rate limiting.** Two limits, both per minute. The general one (100) is counted per signed-in user, and per IP only for anonymous requests; JWT authentication therefore runs before the throttler. Register, login and token have a second limit (10) per IP **+ email**: it stops password guessing on one account, but a client that shares its IP with others (Docker's NAT gateway, an office, a proxy without `TRUST_PROXY`) cannot lock everyone out of logging in. Refresh and logout only use the general limit: a refresh token cannot be guessed. Behind a reverse proxy set `TRUST_PROXY` (e.g. `1`) so the real client IP is used; never enable it without a proxy, as clients could then fake their IP with `X-Forwarded-For`. Requests rejected by `JwtAuthGuard` (missing, invalid or revoked token) never reach the throttler, so the guard counts them itself: 100 per minute per IP in a separate bucket, then 429.
- **Swagger.** Fields hidden with `@Exclude()` and relations the API never loads carry `@ApiHideProperty()`, so the schemas match the real responses. The generic 400 (invalid UUID/query/body) and 429 (rate limit) are added to every matching route by `addCommonErrorResponses` in `main.ts`.
- **Cart concurrency.** Adding to the cart is one `INSERT ... SELECT FROM pizzas ... FOR SHARE ON CONFLICT DO UPDATE`: parallel adds of the same pizza neither fail nor lose quantity, and only a non-deleted pizza can be added. Deleting a pizza locks its row `FOR UPDATE` before clearing carts, so an add and a delete running at the same time are serialized and never leave a cart item of a deleted pizza.

## Tests

The unit tests (Vitest) cover the shopping cart (required: view, add, change quantity, remove, plus quantity validation), checkout (including the double-submit race and cart row locks), admin order filters, order status compare-and-set, pizza deletion and image upload (row lock, rollback, no orphan files), promo-code rules, analytics, admin access to orders of deleted users, auth (token revocation, timing-safe login), password change, idempotent file deletion, alert throttling, DTO validation (incl. the 72-byte password limit), production env checks, Swagger common responses and the error-mapping filter:

```text
$ npx vitest run --reporter=verbose
 ✓ src/modules/storage/local-storage.service.spec.ts > LocalStorageService > saves a file and deletes it by key
 ✓ src/modules/storage/local-storage.service.spec.ts > LocalStorageService > treats an already missing file as deleted (idempotent delete)
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > sends user notifications to the user
 ✓ src/modules/storage/local-storage.service.spec.ts > LocalStorageService > refuses keys that escape the root, including sibling folders with the same prefix
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > sends a critical alert to the admin address
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > suppresses repeated identical critical alerts inside the throttle window
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > sends the same critical alert again after the window
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > does not throttle different critical errors
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService > never throttles user notifications
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts a production config with real secrets
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts the .env.example placeholders outside production
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects the placeholder JWT_ACCESS_SECRET in production
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects the placeholder JWT_REFRESH_SECRET in production
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects the placeholder ADMIN_PASSWORD in production
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > accepts page and limit as query strings
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects page=0
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects page=1000001
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects page=100000000000000000000
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects page=1.5
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects limit=0
 ✓ test/dto-validation.spec.ts > PaginationQueryDto > rejects limit=101
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=0
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=-1
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=1.5
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=100
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=2
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects quantity=null
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto rejects a non-UUID pizzaId
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > AddCartItemDto accepts quantity 1..99
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > UpdateCartItemDto rejects quantity=0
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > UpdateCartItemDto rejects quantity=-3
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > UpdateCartItemDto rejects quantity=2.5
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > UpdateCartItemDto rejects quantity=100
 ✓ test/dto-validation.spec.ts > cart quantity DTOs > UpdateCartItemDto rejects quantity=undefined
 ✓ test/dto-validation.spec.ts > CreateOrderDto > accepts a full order
 ✓ test/dto-validation.spec.ts > CreateOrderDto > requires the comment field (an empty string is allowed)
 ✓ test/dto-validation.spec.ts > OrdersQueryDto.current > parses current=true
 ✓ test/dto-validation.spec.ts > OrdersQueryDto.current > parses current=false
 ✓ test/dto-validation.spec.ts > OrdersQueryDto.current > rejects a non-boolean value instead of treating it as false
 ✓ test/dto-validation.spec.ts > CreatePizzaDto.price > rejects a price that would overflow order totals
 ✓ test/dto-validation.spec.ts > password length in bytes > accepts 72 ASCII characters
 ✓ test/dto-validation.spec.ts > password length in bytes > rejects 37 Cyrillic letters (74 bytes) on register
 ✓ test/dto-validation.spec.ts > password length in bytes > rejects 37 Cyrillic letters (74 bytes) on password change
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 23502 (not_null_violation) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 23514 (check_violation) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 22003 (numeric_value_out_of_range) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps 23505 (unique_violation) to 409
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > keeps HttpException status and message
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > returns 500 and sends a critical alert for unknown errors
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > adds 400 to routes with path/query parameters or a body, and 429 to every route
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > keeps responses a route already documents
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > ignores header parameters and skips the unthrottled health check
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > returns the promo code inside its validity period
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > looks the code up case-insensitively
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > accepts the code exactly at validTo
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects an expired code with 400
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects a code that is not valid yet with 400
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects an unknown code with 404
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > locks the pizza row FOR UPDATE before clearing carts
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > returns 404 for an unknown pizza
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > rolls back (throws) when the image cannot be deleted
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > locks the pizza row, then saves the file and the new path; old file deleted after commit
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > returns 404 and stores no file for a missing or deleted pizza
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > deletes the new file and keeps the old one when the transaction fails
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.findAll > orders by name and then by id for stable pagination
 ✓ src/modules/cart/cart.service.spec.ts > CartService > getCart > returns an empty cart
 ✓ src/modules/cart/cart.service.spec.ts > CartService > getCart > sums quantities and prices of all items
 ✓ src/modules/cart/cart.service.spec.ts > CartService > findItems > reads without locks by default
 ✓ src/modules/cart/cart.service.spec.ts > CartService > findItems > locks the cart rows (not the joined pizzas) FOR UPDATE when asked
 ✓ src/modules/cart/cart.service.spec.ts > CartService > getCart with a pizza deleted concurrently > skips an item whose pizza is no longer loadable instead of failing with 500
 ✓ src/modules/cart/cart.service.spec.ts > CartService > addItem > adds the pizza with one atomic upsert and returns the cart
 ✓ src/modules/cart/cart.service.spec.ts > CartService > addItem > rejects with 400 when the total quantity would exceed 99 (upsert changed no row)
 ✓ src/modules/cart/cart.service.spec.ts > CartService > addItem > returns 404 when the pizza was deleted between the check and the insert
 ✓ src/modules/cart/cart.service.spec.ts > CartService > addItem > returns 404 for an unknown pizza and writes nothing
 ✓ src/modules/cart/cart.service.spec.ts > CartService > updateItem > sets the new quantity
 ✓ src/modules/cart/cart.service.spec.ts > CartService > updateItem > returns 404 when the pizza is not in the cart
 ✓ src/modules/cart/cart.service.spec.ts > CartService > removeItems > deletes the given items of the user and returns how many were deleted
 ✓ src/modules/cart/cart.service.spec.ts > CartService > removeItem > removes the item from the cart
 ✓ src/modules/cart/cart.service.spec.ts > CartService > removeItem > returns 404 when the pizza is not in the cart
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > checkout > rejects an empty cart with 400
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > checkout > computes totals without a promo code and clears the cart
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > checkout > reads the cart items with a row lock inside the transaction
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > checkout > rejects with 409 when a concurrent checkout already took the cart items
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > checkout > applies a 15% promo code
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > findAllForAdmin > filters by the active statuses when current=true
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > findAllForAdmin > filters by a single status
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > findAllForAdmin > rejects current=true combined with status instead of silently ignoring status
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > updateStatus > moves PENDING to CONFIRMED with a compare-and-set update
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > updateStatus > rejects with 409 when the status was changed concurrently
 ✓ src/modules/orders/orders.service.spec.ts > OrdersService > updateStatus > rejects DELIVERED to PENDING with 400
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > rejects a wrong current password with 400 (not 401, which means "session expired")
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > stores the new hash and atomically revokes all sessions
 ✓ src/modules/users/users.service.spec.ts > UsersService > rotateRefreshTokenHash > swaps the hash only if the old one is still stored (compare-and-set)
 ✓ src/modules/users/users.service.spec.ts > UsersService > rotateRefreshTokenHash > reports failure when a concurrent refresh already rotated it
 ✓ src/modules/users/users.service.spec.ts > UsersService > revokeSessions > clears the refresh token and bumps the token version
 ✓ src/modules/users/users.service.spec.ts > UsersService > findOrders > lists the orders of a soft-deleted user as well
 ✓ src/modules/users/users.service.spec.ts > UsersService > findOrders > returns 404 for a user that never existed
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > puts the token version into the access token
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > rejects a wrong password with 401
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > still runs a bcrypt comparison for an unknown email (no timing-based enumeration)
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > rotates with compare-and-set on the old hash
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > rejects the second of two parallel refreshes with the same token (401)
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > rejects a token that is no longer stored (401)
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > logout revokes the refresh token and all issued access tokens
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdateProfileDto.firstName / lastName
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdateProfileDto still allows omitted fields
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > CreatePizzaDto.description / ingredientIds
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdatePizzaDto.name / price
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdatePizzaDto still allows a partial body
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > computes the overall average and the customers in a single query
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > returns the average and no customers when nobody qualifies
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > returns null and no customers when there are no orders at all
 ✓ src/modules/auth/strategies/jwt.strategy.spec.ts > JwtStrategy.validate > accepts a token with the current version
 ✓ src/modules/auth/strategies/jwt.strategy.spec.ts > JwtStrategy.validate > rejects a token issued before logout / password change
 ✓ src/modules/auth/strategies/jwt.strategy.spec.ts > JwtStrategy.validate > rejects a token of a deleted user
 ✓ src/modules/auth/auth.controller.spec.ts > AuthController.token (OAuth2 password flow for Swagger UI) > logs in with username as email and returns an OAuth2 token response
 ✓ src/modules/auth/auth.controller.spec.ts > AuthController.token (OAuth2 password flow for Swagger UI) > propagates 401 for wrong credentials

 Test Files  16 passed (16)
 Tests  117 passed (117)
```

## AI-assisted development

The project was built with Claude Code:
- [`CLAUDE.md`](CLAUDE.md) holds the context and rules for the AI.
- `.claude/settings.json` holds the permissions.
- `.claude/skills/` contains the project skills (`nest-feature-module`, `typeorm-migration`).
- `.mcp.json` registers a PostgreSQL MCP server ([Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp)) so Claude can inspect the dev database: schema, data, `EXPLAIN` plans, index advice. It runs in Docker in `--access-mode=restricted` (read-only transactions), and connects to the compose `postgres` on `localhost:5432` with the `DB_*` variables from the shell, falling back to the dev defaults (`pizza`/`pizza`/`pizza`). Start the database first (`docker compose up -d postgres`); Claude Code asks once to approve the server. Point it only at a dev database: query results go to the model.

The workflow followed the superpowers skills: brainstorming → design → plan → TDD execution → code review (`claude-code-review-prompt.md`, result in `CODE_REVIEW_REPORT.md`) → fixes.
