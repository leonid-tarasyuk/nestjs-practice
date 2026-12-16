# Pizza Delivery API

A backend for a pizza delivery service, built with **NestJS + PostgreSQL + TypeORM**, with authentication in **AWS Cognito** and pizza images in **AWS S3**. Locally both run in emulators inside docker compose, so no AWS account is needed. Emails are sent by a separate **notification microservice** (`notification-service/`) that consumes events from **RabbitMQ**. The design decisions are summarised under [Design notes](#architecture) below.

## Features

- **Auth (AWS Cognito):** registration and login by email/password through the API, which talks to the Cognito user pool. Cognito access token (15 min) plus refresh token; the backend verifies every token (signature, issuer, expiry, client). Logout and password change revoke the refresh token **and** every access token already issued. Roles `admin` and `user` are enforced by global guards. Login and registration are rate limited (10 attempts/min per IP + email).
- **Pizzas:** list and details for everyone. Admins can create, edit, delete pizzas, manage ingredients and upload an image (JPEG/PNG/WEBP, ≤ 5 MB, type checked by magic bytes) stored in **S3**.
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
  - Deleting a pizza rolls back every DB change if the image cannot be deleted from S3.
  - Deleting an account rolls back every DB change if the Cognito user cannot be deleted.
- **Analytics:** the most ordered pizza of a month, and customers with a high average order value.
- **Email notifications as a microservice** (the task's Super Additional Requirement ★): the API publishes events (registration, account deletion, critical 5xx errors) to RabbitMQ; `notification-service` consumes them and sends the emails through a pluggable channel system (identical critical alerts at most once per 5 minutes). Failed sends are retried and then dead-lettered. Locally the emails go to Mailpit.
- **Logging:** structured JSON logs (pino) for HTTP requests, business events and errors.
- **Swagger** at `/docs` (can be turned off with `SWAGGER_ENABLED=false`).
- **Security:** helmet headers, rate limiting (100 requests/min per user, or per IP for anonymous requests; 10/min per IP + email on register/login/token, 10/min per user on password change), optional CORS whitelist (`CORS_ORIGINS`).
- **Health check:** `GET /api/health` (used by the Docker healthcheck).

## Quick start (Docker)

```bash
cp .env.example .env
# The container runs with NODE_ENV=production, which refuses the example admin password:
# set ADMIN_PASSWORD in .env (8+ characters).
docker compose up --build
```

| Service | URL |
|---|---|
| API | http://localhost:3000/api |
| Swagger UI | http://localhost:3000/docs (JSON: `/docs-json`) |
| Mailpit (emails) | http://localhost:8025 |
| RabbitMQ management UI | http://localhost:15672 (`pizza` / `pizza`; AMQP on 5672) |
| notification-service | no HTTP port: consumes the `notifications` queue |
| PostgreSQL | localhost:5432 (`pizza` / `pizza`) |
| S3 emulator (moto) | http://localhost:5000 (bucket `pizza-media`) |
| Cognito emulator (cognito-local) | http://localhost:9229 (pool `local_pizza`, client `pizzaclientlocal`) |

Everything except the API is published on `127.0.0.1` only, so it is not reachable from other machines.

To try it out, click **Authorize** in Swagger and use either scheme:
- **password (OAuth2):** enter the email as *username* and the password, then click *Authorize*. Swagger gets the token from `POST /api/auth/token` (OAuth2 password grant) and sends it as `Bearer` automatically.
- **bearer:** call `POST /api/auth/login` and paste the returned `accessToken`.

On start, `aws-init` creates the bucket in moto, and the app container runs migrations and seeds an administrator from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (in Cognito and in the DB). The `.env.example` password `Admin123!` is accepted only for local development; with `NODE_ENV=production` both the seed and the app refuse to start with it.

### Local AWS emulators

- **Cognito → [cognito-local](https://github.com/jagregory/cognito-local).** The user pool and the app client come from `docker/cognito-local` with fixed ids, copied into the `cognito-data` volume on first start; users persist there. Tokens carry the issuer `http://localhost:9229/local_pizza`.
- **S3 → [moto](https://github.com/getmoto/moto) server.** It keeps everything in memory: uploaded images and the bucket itself are lost when the `moto` container restarts. `aws-init` creates the bucket only during `docker compose up`, so after a restart of `moto` run `docker compose up -d` again (or `docker compose run --rm aws-init`); until then uploads fail with 500.
- **Why not LocalStack:** since 2026-03-23 every LocalStack image needs an account auth token, and Cognito was never in the free tier. Both emulators above run without any account.
- To reset local users, remove the volume: `docker compose rm -sf cognito-local && docker volume rm nestjs-practice_cognito-data`. DB users then cannot log in until re-registered (the admin is recreated by the seed).

### Running against real AWS

> Status: the AWS path is covered by unit tests and checked against the AWS documentation. It has **not yet been verified against a real AWS account** (planned once an account is available).

The code is the same in both environments; only the env differs. `docker compose up` always uses the emulators (the app container pins its `AWS_*` values in `docker-compose.yml`), so against real AWS the API runs with npm, with PostgreSQL and Mailpit still from compose.

1. **Install and sign in to the AWS CLI v2** with a user that may manage Cognito, S3 and IAM:
   ```bash
   aws configure            # access key, secret key, default region (e.g. eu-central-1)
   aws sts get-caller-identity
   ```
2. **Create the resources.** `scripts/aws-setup.sh` creates the user pool (self sign-up disabled, email as username), the app client without a secret, the bucket `pizza-media-<account>-<region>` (versioned, public read on `pizzas/*` only) and the IAM policy `pizza-api-policy` with exactly the permissions below. It is idempotent: running it again reuses what exists.
   ```bash
   AWS_REGION=eu-central-1 ./scripts/aws-setup.sh
   ```
   If the account blocks public bucket policies (account-level S3 Block Public Access), the bucket policy step fails with AccessDenied: turn off "Block public access ... through bucket policies" in the account-level S3 settings, or serve the images through CloudFront instead.
3. **Configure `.env`.** Replace the AWS block of `.env` with the lines the script prints at the end (`*_ENDPOINT` and `AWS_COGNITO_ISSUER` empty, `AWS_S3_FORCE_PATH_STYLE=false`). **Delete `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`** (the emulator values `test`): the SDK then uses the credentials from `aws configure` locally, or the IAM role on a server.
4. **Start the API** (the seed creates the admin in the real user pool):
   ```bash
   docker compose up -d postgres rabbitmq mailpit notification-service
   npm run build
   npm run migration:run
   npm run seed
   npm run start:prod
   ```
   With `NODE_ENV=production`, set a real `ADMIN_PASSWORD` (the `.env.example` one is refused).
5. **Check it** in Swagger (http://localhost:3000/docs): register, log in, upload a pizza image as admin. The `imageUrl` points to `https://<bucket>.s3.<region>.amazonaws.com/pizzas/...`, and the user appears in the Cognito console.
6. **On a server** (EC2, ECS, ...) attach `pizza-api-policy` to the app's IAM role instead of using personal keys.
7. **Clean up** when done: `AWS_REGION=eu-central-1 ./scripts/aws-teardown.sh` asks for confirmation, then deletes the bucket with all object versions, the user pool with all users, and the policy. Run it with the same `PREFIX` / `BUCKET` as the setup if you changed them.

The app needs these IAM permissions:

| Service | Actions | Resource |
|---|---|---|
| Cognito | `cognito-idp:AdminGetUser`, `AdminCreateUser`, `AdminSetUserPassword`, `AdminDeleteUser` | the user pool |
| S3 | `s3:PutObject`, `s3:DeleteObject` | `arn:aws:s3:::<bucket>/pizzas/*` |

`InitiateAuth` is a public app-client call and needs no IAM permission. Self sign-up is disabled in the pool (`AllowAdminCreateUserOnly`): users are created only by the API, so nobody can claim an email directly at Cognito.

## Local development

```bash
npm install
cp .env.example .env
docker compose up -d postgres mailpit moto cognito-local aws-init rabbitmq notification-service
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

To work on the notification service itself, stop its container and run it from source (it has its own `package.json`, tests and lint):

```bash
docker compose stop notification-service
cd notification-service
npm install
cp .env.example .env
npm run start:dev      # or: npm test, npm run lint, npm run build
```

## Environment variables

| Variable | Description | Default (`.env.example`) |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | PostgreSQL connection | `localhost`, `5432`, `pizza`, `pizza`, `pizza` |
| `AWS_REGION` | AWS region | `eu-central-1` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | read by the AWS SDK; any value for the emulators, unset in AWS (IAM role) | `test`, `test` |
| `AWS_S3_MEDIA_BUCKET` | bucket for pizza images | `pizza-media` |
| `AWS_S3_ENDPOINT` | S3 emulator URL; empty = real S3 | `http://localhost:5000` |
| `AWS_S3_FORCE_PATH_STYLE` | path-style S3 URLs (emulators) | `true` (default `false`) |
| `AWS_S3_PUBLIC_URL` | public base URL of the images (bucket URL or CloudFront); `imageUrl` = this + `/` + key | `http://localhost:5000/pizza-media` |
| `AWS_COGNITO_USER_POOL_ID`, `AWS_COGNITO_CLIENT_ID` | user pool and app client (no client secret) | `local_pizza`, `pizzaclientlocal` |
| `AWS_COGNITO_ENDPOINT` | Cognito emulator URL; empty = real Cognito | `http://localhost:9229` |
| `AWS_COGNITO_ISSUER` | expected token issuer; empty = derived from the endpoint, or the AWS issuer | empty (compose sets it for the app container) |
| `RABBITMQ_URL` | RabbitMQ for notification events (`amqp://` or `amqps://`) | `amqp://pizza:pizza@localhost:5672` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | seeded administrator (the example password is refused in production) | `admin@pizza.local`, `Admin123!` |
| `CORS_ORIGINS` | comma-separated origins allowed by CORS (empty = CORS off) | empty |
| `SWAGGER_ENABLED` | serve Swagger UI at `/docs` | `true` |
| `TRUST_PROXY` | Express `trust proxy` when a reverse proxy is in front: `1` (hops), `true` or trusted addresses; empty = off | empty |

Every variable is validated on startup with Joi. The app refuses to start with an invalid config, and in production also with the `.env.example` admin password.

`notification-service` has its own `.env.example` (in docker compose the values come from `docker-compose.yml`):

| Variable | Description | Default |
|---|---|---|
| `RABBITMQ_URL` | RabbitMQ to consume from | `amqp://pizza:pizza@localhost:5672` |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | SMTP settings | `localhost`, `1025`, `Pizza Delivery <no-reply@pizza.local>` |
| `MAIL_SECURE` | TLS from the start (port 465); port 587 upgrades with STARTTLS when the server offers it | `false` |
| `MAIL_USER`, `MAIL_PASSWORD` | SMTP login for a real mail provider; both or neither (Mailpit needs none) | — |
| `RETRY_DELAYS_MS` | pauses before each retry of a failed send, comma-separated; then the message is dead-lettered | `1000,2000,4000` |
| `ADMIN_ALERT_EMAIL` | receives critical-error emails | `alerts@pizza.local` |

Compose also reads `RABBITMQ_USER` / `RABBITMQ_PASSWORD` (default `pizza` / `pizza`) for the broker and both services.

## API overview

All routes are prefixed with `/api`. Routes other than `/auth/register`, `/auth/login`, `/auth/token`, `/auth/refresh` and `/health` need `Authorization: Bearer <accessToken>`. Pizza images are public S3 URLs (`imageUrl`, see Design notes).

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
| 401 | missing, invalid, expired or revoked token (also a token of another user pool or app client, or an ID token), or wrong login credentials |
| 403 | wrong role |
| 404 | entity not found |
| 409 | duplicate email, promo code or ingredient; cart changed during checkout; order status changed concurrently |
| 413 | image larger than 5 MB |
| 429 | too many requests (rate limit), also after too many requests with an invalid token |
| 500 | unexpected error (e.g. S3 or Cognito unreachable; a failed pizza or account delete is rolled back); an alert email is sent |
| 503 | the token cannot be checked (Cognito JWKS unreachable); not counted as an invalid token, an alert email is sent |

## Architecture

The app is a modular monolith (`src/modules/*`). Each module is layered **Controller → Service → Repository**:
- **Controllers** handle HTTP only.
- **Services** contain the business logic and transactions.

Modules talk to each other only through exported services. The rules for AI-assisted work are in [`CLAUDE.md`](CLAUDE.md).

```
src/
  common/     guards (Cognito token, roles), decorators (@Public, @Roles, @CurrentUser), exception filter, pagination
  config/     env validation
  database/   data source, migrations, admin seed
  modules/    auth, cognito, users, pizzas (+ingredients), cart, promo-codes, orders, analytics, storage,
              notifications (publishes events to RabbitMQ)
notification-service/   separate Nest microservice (own package.json, Dockerfile, tests)
  src/contracts/        the event contract (a copy of the API's notification-events.ts)
  src/notifications/    consumer (ack/retry/dead-letter), dispatcher (texts, alert throttling), channels (email)
```

Notifications flow:

```
API ──emit(event)──▶ RabbitMQ queue "notifications" ──▶ notification-service ──SMTP──▶ Mailpit / mail server
                              │ (failed 4×, or invalid)
                              ▼
                     "notifications.dlq" (7 days, max 10 000)
```

Design notes:
- **Soft delete.** Users and pizzas get a `deleted_at` timestamp instead of being removed, so order history and analytics stay correct. Order items store a snapshot of the pizza name and price. The email is unique only among active accounts (a partial unique index).
- **Pizza delete transaction.** In one DB transaction: remove the pizza from carts, clear `image_path`, soft-delete the pizza, then `DeleteObject` in S3. If S3 fails (network, missing permission), the transaction throws, every DB change is rolled back and the API returns 500. S3 treats deleting a missing key as success, so a lost object can never make a pizza undeletable. Known limit: S3 is not part of the DB transaction, so if the COMMIT itself fails after the object was deleted, the pizza stays active without its image (a re-upload fixes it). In AWS, enable bucket versioning (`aws-setup.sh` does): a deleted object can then be restored.
- **Analytics:**
  - The top pizza is calculated with QueryBuilder over non-cancelled orders of the month. Month bounds are in **UTC**; years 1970–9999 are accepted (`Date.UTC` would read 0000–0099 as 1900–1999). Ties are broken by the number of orders, then by pizza id, so the answer is deterministic.
  - High-value customers use one raw SQL statement with CTEs, so the reported overall average is exactly the threshold that was applied (one snapshot). The overall average is the mean of the per-user average order values of **all** users with at least one non-cancelled order; a user is listed if they have ≥ 3 non-cancelled orders and their average is ≥ that overall average. Deleted accounts count toward the overall average (their orders are real history) but are not listed.
- **Notifications (microservice).** The API's `NotificationService.notify(event)` publishes the event over RabbitMQ (`@nestjs/microservices`, durable queue `notifications`, persistent messages): pattern = event type, data = the event without its type. `notification-service` renders the emails, applies the alert throttling and sends them through every registered `NotificationChannel` (email today). Recipient addresses are never logged, by either side (SMTP error replies are logged with their codes and addresses masked). On a 5xx the API logs only the error name, message, SQLSTATE code and stack: a database error's SQL parameters (emails, password and token hashes) never reach the logs.
  - **No publish guarantee (a deliberate choice).** Publishing is fire-and-forget: a request never waits for or fails because of the broker. While RabbitMQ is unavailable an event is dropped at once and logged as lost, like an email when SMTP was down before; it is not buffered, so memory does not grow during an outage and no burst of stale alerts follows it. A publish the broker does not confirm within 2 s is logged as lost too. The API starts without RabbitMQ and connects as soon as it is up (retry every 5 s). A transactional outbox would add the guarantee if it is ever needed, without changing the callers.
  - **Consumer.** Manual ack, prefetch 10. A message is acked only once handled: sent, or deliberately throttled. A failed send is retried after 1, 2 and 4 s by default (`RETRY_DELAYS_MS`, e.g. `10000,60000,300000` to ride out a longer SMTP outage; SMTP timeouts 10/10/30 s), then rejected without requeue, and RabbitMQ moves it to `notifications.dlq`. A message that does not match the contract (wrong fields, not JSON, unknown pattern) goes there at once, so a poison message is never retried in a loop. Delivery is at-least-once: a message being sent while the service stops, or whose ack fails because RabbitMQ restarted, is redelivered (and may arrive twice); the service never resends on its own after a successful send.
  - **Dead-letter queue.** Inspect it in the RabbitMQ UI (Queues → `notifications.dlq` → Get messages). Once the cause is fixed (e.g. the SMTP server is back), `npm run dlq:replay` in `notification-service/` (or `docker compose exec notification-service npm run dlq:replay`) moves the dead letters back to `notifications`: only the messages present when it starts, so one that fails again is not replayed in a loop, and each is removed from the DLQ only after RabbitMQ confirmed the republish. Its messages hold emails and first names, also of deleted users, so they expire after 7 days and the queue keeps at most 10 000. RabbitMQ data is in the `rabbitmq-data` volume.
  - **Critical alerts.** Identical alerts (same route template, e.g. `GET /api/pizzas/:id`, and message) are sent once per 5 minutes, and at most 20 different alerts per window, so an error storm does not flood the admin mailbox; ids and query strings cannot multiply the emails. The window lives in the service's memory, so it applies per instance. An alert whose send failed can be sent by the retry.
  - **Contract.** The API and the service are separate packages, so the event contract (queue names and arguments, event types) is the file `notification-events.ts` in both. The two copies must be identical: a test in the API fails when they differ. Change them together.
- **Storage.** `StorageService` is an abstraction bound to `S3StorageService` (`PutObject` with the detected content type, `DeleteObject`). The DB stores only the object key (`pizzas/<uuid>.png`).
- **Public images.** `imageUrl` = `AWS_S3_PUBLIC_URL` + key. Images are public on purpose: they are embedded with `<img src>`, which cannot send a Bearer token, and they are not sensitive. In AWS the bucket allows public read on `pizzas/*` only; behind CloudFront, point `AWS_S3_PUBLIC_URL` at the distribution.
- **Cognito integration.** The API keeps its own auth endpoints and calls Cognito (`AdminCreateUser` + `AdminSetUserPassword` to register, `InitiateAuth`, `AdminDeleteUser`), so Swagger and any client work the same with the emulator and with AWS. The Cognito username is the email; the `users` row is linked by `cognito_sub`. Roles stay in the DB (not Cognito groups), so `@Roles` and role changes apply immediately. If setting the password or the DB insert fails after `AdminCreateUser`, the Cognito user is deleted again, so the email is not blocked; if even that fails, its `sub` is logged for manual cleanup. Self sign-up is disabled in the pool; cognito-local ignores that setting, so the API also removes an `UNCONFIRMED` user (only a direct `SignUp` at Cognito creates one) when someone registers that email.
- **Accounts created before the move to Cognito.** The migration drops `password_hash`, and passwords cannot be moved to Cognito. Only the admin is linked again (by the seed). Other existing accounts can neither log in (no Cognito user) nor register again (the email is taken in the DB): they need a new account or an admin-side reset. Migrating them was out of scope (see the design doc).
- **Admin seed.** Runs on every container start and never promotes an account it did not create: if `ADMIN_EMAIL` belongs to an existing non-admin account (e.g. someone registered it after the admin deleted their account), the seed refuses and logs it. A Cognito user without an active row is taken over with `ADMIN_PASSWORD`.
- **Token verification.** `JwtAuthGuard` verifies the access token with `aws-jwt-verify` (JWKS signature, issuer, expiry, `token_use=access`, `client_id`), then loads the user by `sub`: a deleted user gets 401. A JWKS or network outage is not the client's fault: it answers 503 (and sends the alert) instead of a 401 that would end the session, and is not counted toward the invalid-token limit.
- **Session revocation.** Cognito alone does not stop an access token before it expires, and cognito-local has no global sign-out and resets `auth_time` on every refresh. So revocation lives in the app and works the same everywhere:
  - Logout and password change set `users.sessions_revoked_at` and clear `refresh_token_hash` in one UPDATE. A password change revokes the sessions before it sets the new password in Cognito: if that then fails, the user only logs in again, and old tokens can never outlive the old password.
  - Access tokens whose `auth_time` is not after `sessions_revoked_at` are rejected. In AWS `auth_time` is the original sign-in, so this also rejects tokens someone refreshed directly at Cognito. `auth_time` has second precision: a login in the same second as a logout would get an already-revoked session, so it is refused with 429 ("try again in a second") and the client simply logs in again.
  - `/auth/refresh` accepts only the refresh token whose SHA-256 is stored for the user. One refresh token is stored per user, so logging in on a new device ends the previous session (a deliberate single-session design).
  - Known local-only limit: a client that calls cognito-local directly (not this API) with an old refresh token gets a token that passes. Through the API there is no such gap; in AWS the `auth_time` check closes it.
- **Account delete transaction.** Cart items are deleted and the user soft-deleted in one transaction, `AdminDeleteUser` last; if Cognito fails, everything rolls back (500). Known limit: if the COMMIT itself fails after that, the DB account stays without a Cognito user and can no longer log in.
- **Image upload.** The upload runs in a transaction holding the pizza row lock (`FOR UPDATE`), like delete: parallel uploads and a parallel delete are serialized, a deleted pizza gets 404 and no object, the new object is removed if the transaction fails, and the old one is removed only after commit.
- **Checkout and order status.** Checkout reads the cart rows `FOR UPDATE OF cart_items`, so a parallel quantity change either lands before the order or waits for it; a second parallel checkout then sees an empty cart. A status change is a compare-and-set `UPDATE ... WHERE status = <checked status>`; if another admin changed it first, the API returns 409 instead of applying a forbidden transition.
- **Passwords** are stored only in Cognito (pool policy: at least 8 characters). The API keeps the earlier limit of 72 **bytes** in UTF-8, not 72 characters.
- **Pagination** always ends the sort with a unique column (`id`), so pages never repeat or skip rows with equal names.
- **Deleted users' orders.** `GET /users/:id/orders` works for soft-deleted accounts too: their order history is kept.
- **Rate limiting.** Two limits, both per minute. The general one (100) is counted per signed-in user, and per IP only for anonymous requests; JWT authentication therefore runs before the throttler. Register, login and token have a second limit (10) per IP **+ email**; password change has the same limit per user, so a stolen access token cannot be used to guess the current password (in AWS, failed attempts could also lock the owner out of Cognito): it stops password guessing on one account, but a client that shares its IP with others (Docker's NAT gateway, an office, a proxy without `TRUST_PROXY`) cannot lock everyone out of logging in. Refresh and logout only use the general limit: a refresh token cannot be guessed. Behind a reverse proxy set `TRUST_PROXY` (e.g. `1`) so the real client IP is used; never enable it without a proxy, as clients could then fake their IP with `X-Forwarded-For`. Requests rejected by `JwtAuthGuard` (missing, invalid or revoked token) never reach the throttler, so the guard counts them itself: 100 per minute per IP in a separate bucket, then 429.
- **Swagger.** Fields hidden with `@Exclude()` and relations the API never loads carry `@ApiHideProperty()`, so the schemas match the real responses. The generic 400 (invalid UUID/query/body) and 429 (rate limit) are added to every matching route by `addCommonErrorResponses` in `main.ts`.
- **Cart concurrency.** Adding to the cart is one `INSERT ... SELECT FROM pizzas ... FOR SHARE ON CONFLICT DO UPDATE`: parallel adds of the same pizza neither fail nor lose quantity, and only a non-deleted pizza can be added. Deleting a pizza locks its row `FOR UPDATE` before clearing carts, so an add and a delete running at the same time are serialized and never leave a cart item of a deleted pizza.

## Tests

The unit tests (Vitest) cover the shopping cart (required: view, add, change quantity, remove, plus quantity validation), checkout (including the double-submit race and cart row locks), admin order filters, order status compare-and-set, pizza deletion and image upload (row lock, rollback, no orphan files), promo-code rules, analytics, admin access to orders of deleted users, auth on Cognito (registration with compensation, error mapping, session revocation incl. refresh and the same-second login), token verification, the auth guard, password change and account deletion with rollback, S3 storage, the notification publisher (no waiting on the broker, reconnect) and the event contract, DTO validation (incl. the 72-byte password limit), production env checks, Swagger common responses and the error-mapping filter:

```text
$ npx vitest run --reporter=verbose
 ✓ src/common/throttling/throttling.spec.ts > defaultTracker > tracks a signed-in user by id, not by the (possibly shared) IP
 ✓ src/common/throttling/throttling.spec.ts > defaultTracker > tracks an anonymous request by IP
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > tracks a login by IP + normalised email
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > reads the OAuth2 form field "username" (POST /auth/token)
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > tracks a signed-in user without an email in the body by user id
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > falls back to the IP without a usable email (body undefined)
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > falls back to the IP without a usable email (body {})
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > falls back to the IP without a usable email (body {"email":42})
 ✓ src/common/throttling/throttling.spec.ts > credentialsTracker > falls back to the IP without a usable email (body {"email":"   "})
 ✓ src/common/throttling/throttling.spec.ts > parseTrustProxy > maps TRUST_PROXY="" to undefined
 ✓ src/common/throttling/throttling.spec.ts > parseTrustProxy > maps TRUST_PROXY="false" to false
 ✓ src/common/throttling/throttling.spec.ts > parseTrustProxy > maps TRUST_PROXY="true" to true
 ✓ src/common/throttling/throttling.spec.ts > parseTrustProxy > maps TRUST_PROXY="1" to 1
 ✓ src/common/throttling/throttling.spec.ts > parseTrustProxy > maps TRUST_PROXY="loopback, 10.0.0.0/8" to "loopback, 10.0.0.0/8"
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > creates the Cognito user and the admin row on a fresh install
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > changes nothing when the admin is already linked
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > links the admin row created before Cognito
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > refuses to promote an account that is not an admin
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > refuses when the admin row is linked to another Cognito user
 ✓ src/database/seeds/admin-seed.spec.ts > seedAdmin > resets the password of a pre-existing Cognito user before making it the admin
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > talks to real Cognito without an endpoint, to the emulator with one
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > creates a confirmed user with the admin API and sets a permanent password
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > deletes the new user again when the password is refused, answering 400
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > deletes the new user again and rethrows when setting the password fails
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > verifies access tokens of the app client against real Cognito when no endpoint is set
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > uses the emulator JWKS and derives the issuer from the endpoint
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > uses AWS_COGNITO_ISSUER when set (app reaches the emulator under another host name)
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > with the emulator, rejects tokens that are not access tokens of the app client: {"token_use":"id","client_id":"client1"}
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > logs the sub (not the email) when that cleanup fails too
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > replaces an unconfirmed user someone created directly at Cognito
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > keeps a confirmed user and answers 409
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > signUp > maps UsernameExistsException to 409
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > login > returns the tokens of a USER_PASSWORD_AUTH sign-in
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > login > maps NotAuthorizedException to 401 "Invalid email or password"
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > login > maps UserNotFoundException to 401 "Invalid email or password"
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > login > maps InvalidPasswordException to 401 "Invalid email or password"
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > login > rethrows unknown errors unchanged
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > refresh > keeps the presented refresh token when Cognito does not rotate it
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > refresh > maps NotAuthorizedException to 401 "Invalid or expired refresh token"
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > checkPassword > returns true when the password signs in
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > checkPassword > returns false on NotAuthorizedException
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > checkPassword > returns false on InvalidPasswordException
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > checkPassword > rethrows other errors
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > setPassword sets a permanent password
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > deleteUser > deletes the user from the pool
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > deleteUser > treats UserNotFoundException as success
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > deleteUser > rethrows other errors
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > createConfirmedUser > returns the sub of an existing user without creating one
 ✓ src/modules/cognito/cognito.service.spec.ts > CognitoService > createConfirmedUser > creates the user without an invite and sets a permanent password
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > with the emulator, rejects tokens that are not access tokens of the app client: {"token_use":"access","client_id":"other-client"}
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > returns sub and auth_time of a valid token
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > with the emulator, loads the JWKS over http once and hands it to the verifier
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > with real Cognito, leaves JWKS fetching to the library
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > propagates verification errors
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > reports FetchError as verification unavailable
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > reports JwksNotAvailableInCacheError as verification unavailable
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > reports a failed emulator JWKS load as verification unavailable
 ✓ src/modules/cognito/cognito-token-verifier.spec.ts > CognitoTokenVerifier > keeps token errors as they are
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts a production config for real AWS (no emulator endpoints)
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts the local AWS settings from .env.example
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires AWS_REGION
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires AWS_S3_MEDIA_BUCKET
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires AWS_S3_PUBLIC_URL
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires AWS_COGNITO_USER_POOL_ID
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires AWS_COGNITO_CLIENT_ID
 ✓ src/config/env.validation.spec.ts > envValidationSchema > allows empty AWS_S3_ENDPOINT, AWS_COGNITO_ENDPOINT and AWS_COGNITO_ISSUER (real AWS)
 ✓ src/config/env.validation.spec.ts > envValidationSchema > defaults AWS_S3_FORCE_PATH_STYLE to false
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires RABBITMQ_URL, an amqp or amqps URL
 ✓ src/config/env.validation.spec.ts > envValidationSchema > no longer requires MAIL_* or ADMIN_ALERT_EMAIL
 ✓ src/config/env.validation.spec.ts > envValidationSchema > no longer requires JWT_* or UPLOAD_DIR
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts TRUST_PROXY=""
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts TRUST_PROXY="1"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts TRUST_PROXY="true"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts TRUST_PROXY="loopback, 10.0.0.0/8"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts the .env.example admin password outside production
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects the .env.example admin password in production
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > publishes the event with its type as pattern and the rest as data
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > drops the event when RabbitMQ is not connected, logging it as lost without the address
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > treats a blocked connection as unavailable until it is unblocked
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > logs the event as lost when publishing fails
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > logs the event as lost when the broker does not confirm in time
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > never throws, even when the client throws synchronously
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > keeps trying to connect when RabbitMQ is down at startup
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > logs the reason of a failed connect whatever was rejected
 ✓ src/modules/notifications/notification.service.spec.ts > NotificationService (publisher) > stops reconnecting and closes the client on shutdown
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > adds 400 to routes with path/query parameters or a body, and 429 to every route
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > keeps responses a route already documents
 ✓ src/common/swagger/common-responses.spec.ts > addCommonErrorResponses > ignores header parameters and skips the unthrottled health check
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 23502 (not_null_violation) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 23514 (check_violation) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 22003 (numeric_value_out_of_range) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 22021 (character_not_in_repertoire) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps PostgreSQL 22P05 (untranslatable_character) to 400 without a critical alert
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > maps 23505 (unique_violation) to 409
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > keeps HttpException status and message
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > returns 500 and sends a critical alert for unknown errors
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > alerts with a non-empty message for [AggregateError]
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > alerts with a non-empty message for ''
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > 5xx logging and alerts > never logs the SQL parameters of a database error
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > 5xx logging and alerts > uses the route template, without ids or query, as the alert context
 ✓ src/common/filters/all-exceptions.filter.spec.ts > AllExceptionsFilter > 5xx logging and alerts > falls back to the path without the query string when no route matched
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
 ✓ test/dto-validation.spec.ts > RefreshTokenDto > accepts an opaque Cognito refresh token
 ✓ test/dto-validation.spec.ts > RefreshTokenDto > rejects an empty or oversized token
 ✓ test/dto-validation.spec.ts > RefreshTokenDto > rejects an empty or oversized token
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > accepts month=2026-12
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > accepts month=1970-01
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > accepts month=9999-12
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > rejects month=0099-05
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > rejects month=0000-01
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > rejects month=1969-12
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > rejects month=2026-13
 ✓ test/dto-validation.spec.ts > TopPizzaQueryDto > rejects month=2026-1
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
 ✓ src/modules/auth/session-revocation.spec.ts > isSessionRevoked > is false when the sessions were never revoked
 ✓ src/modules/auth/session-revocation.spec.ts > isSessionRevoked > is true for a sign-in before the revocation second
 ✓ src/modules/auth/session-revocation.spec.ts > isSessionRevoked > is true for a sign-in in the same second as the revocation
 ✓ src/modules/auth/session-revocation.spec.ts > isSessionRevoked > is false for a sign-in after the revocation second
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
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdateProfileDto.firstName / lastName
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdateProfileDto still allows omitted fields
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > CreatePizzaDto.description / ingredientIds
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdatePizzaDto.name / price
 ✓ test/dto-null-validation.spec.ts > optional DTO fields reject explicit null > UpdatePizzaDto still allows a partial body
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > locks the pizza row FOR UPDATE before clearing carts
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > returns 404 for an unknown pizza
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.remove > rolls back (throws) when the image cannot be deleted
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > locks the pizza row, then saves the file and the new path; old file deleted after commit
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > returns 404 and stores no file for a missing or deleted pizza
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.uploadImage > deletes the new file and keeps the old one when the transaction fails
 ✓ src/modules/pizzas/pizzas.service.spec.ts > PizzasService.findAll > orders by name and then by id for stable pagination
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > register > 409 when the email is already registered, without calling Cognito
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > register > signs up in Cognito, stores the user with its sub, notifies and signs in
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > register > deletes the Cognito user again when the DB insert fails
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > register > logs the orphan sub (not the email) when the compensation fails too
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > login > returns the Cognito tokens and the DB user, and stores the refresh token hash
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > login > 401 "Invalid email or password" for a Cognito user without an active DB account
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > login > 429 "try again in a second" when the session falls in the revoked second
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > returns the new pair when the session is live
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > 401 "Refresh token has been revoked" when no session holds this token
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > 401 "Token has been revoked" when the refreshed session was signed in before a revocation
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > refresh > 401 when the refreshed token belongs to another Cognito user
 ✓ src/modules/auth/auth.service.spec.ts > AuthService > logout revokes the sessions in the DB
 ✓ test/throttling.spec.ts > rate limiting with a shared client IP > brute force on one email is stopped without locking out other emails
 ✓ test/throttling.spec.ts > rate limiting with a shared client IP > uses the client IP from X-Forwarded-For when TRUST_PROXY is set
 ✓ test/notification-contract.spec.ts > notification event contract > is the same file in the API and in notification-service
 ✓ test/throttling.spec.ts > rate limiting with a shared client IP > gives every signed-in user an own general bucket
 ✓ test/throttling.spec.ts > rate limiting with a shared client IP > limits password changes per user to the credentials rate
 ✓ test/throttling.spec.ts > credentials throttling on real routes > applies to PATCH /users/me/password
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > rejects a wrong current password with 400 (not 401, which means "session expired")
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > rejects a new password equal to the current one with 400
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > sets the new password in Cognito and revokes every session
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > revokes the sessions before changing the password
 ✓ src/modules/users/users.service.spec.ts > UsersService > changePassword > leaves the password unchanged when revoking the sessions fails
 ✓ src/modules/users/users.service.spec.ts > UsersService > remove > clears the cart, soft-deletes the user and deletes the Cognito user, then notifies
 ✓ src/modules/users/users.service.spec.ts > UsersService > remove > rolls back (500) and sends no email when Cognito cannot delete the user
 ✓ src/modules/users/users.service.spec.ts > UsersService > revokeSessions > clears the refresh token and sets sessions_revoked_at to now
 ✓ src/modules/users/users.service.spec.ts > UsersService > findByCognitoSub looks the user up by the Cognito sub
 ✓ src/modules/users/users.service.spec.ts > UsersService > findByRefreshTokenHash finds the session holder of a refresh token
 ✓ src/modules/users/users.service.spec.ts > UsersService > setCognitoSub links the user to its Cognito account
 ✓ src/modules/users/users.service.spec.ts > UsersService > findOrders > lists the orders of a soft-deleted user as well
 ✓ src/modules/users/users.service.spec.ts > UsersService > findOrders > returns 404 for a user that never existed
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > save puts image.png under pizzas/<uuid> with its content type
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > save puts image.jpg under pizzas/<uuid> with its content type
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > save puts image.webp under pizzas/<uuid> with its content type
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > delete sends DeleteObject for the key
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > delete propagates S3 errors
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > talks to real S3 (no endpoint) when AWS_S3_ENDPOINT is empty
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > uses the emulator endpoint and path-style URLs when configured
 ✓ src/modules/storage/s3-storage.service.spec.ts > S3StorageService > serves images from AWS_S3_PUBLIC_URL (single slash between base and key)
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > returns the promo code inside its validity period
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > looks the code up case-insensitively
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > accepts the code exactly at validTo
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects an expired code with 400
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects a code that is not valid yet with 400
 ✓ src/modules/promo-codes/promo-codes.service.spec.ts > PromoCodesService.getValidByCode > rejects an unknown code with 404
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > lets a valid token through and sets req.user without counting anything
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > does not touch public routes
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 401 when the Authorization header is missing
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 401 when the Authorization header is not a Bearer token
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 401 (not 500) when the verifier rejects the token
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 401 "User no longer exists" when no active user has this sub
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 401 "Token has been revoked" for a sign-in before logout / password change
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > accepts a sign-in after the revocation
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > counts a rejected token per IP and still answers 401
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > answers 429 once the IP sent too many invalid tokens
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > does not turn database errors into 401
 ✓ src/common/guards/jwt-auth.guard.spec.ts > JwtAuthGuard > 503 when token verification is unavailable, without counting the request
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > computes the overall average and the customers in a single query
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > returns the average and no customers when nobody qualifies
 ✓ src/modules/analytics/analytics.service.spec.ts > AnalyticsService.highValueCustomers > returns null and no customers when there are no orders at all
 ✓ src/modules/auth/auth.controller.spec.ts > AuthController.token (OAuth2 password flow for Swagger UI) > logs in with username as email and returns an OAuth2 token response
 ✓ src/modules/auth/auth.controller.spec.ts > AuthController.token (OAuth2 password flow for Swagger UI) > propagates 401 for wrong credentials
 Test Files  23 passed (23)
      Tests  244 passed (244)
```

The notification service has its own suite (event parsing, ack/retry/dead-letter, email texts and alert throttling, SMTP timeouts, env validation):

```text
$ cd notification-service && npx vitest run --reporter=verbose
 ✓ src/notifications/parse-event.spec.ts > parseEvent > accepts a valid user.registered event
 ✓ src/notifications/parse-event.spec.ts > parseEvent > accepts a valid user.deleted event
 ✓ src/notifications/parse-event.spec.ts > parseEvent > accepts a valid system.critical-error event
 ✓ src/notifications/parse-event.spec.ts > parseEvent > accepts a valid system.critical-error event
 ✓ src/notifications/parse-event.spec.ts > parseEvent > keeps only the contract fields
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects user.registered with data {"firstName":"A"}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects user.registered with data {"to":"not-an-email","firstName":"A"}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects user.deleted with data {"to":"a@b.c","firstName":""}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects user.deleted with data {"to":"a@b.c","firstName":42}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects system.critical-error with data {"message":""}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects system.critical-error with data {"message":"boom","stack":42}
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects system.critical-error with data null
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects system.critical-error with data "boom"
 ✓ src/notifications/parse-event.spec.ts > parseEvent > rejects order.created with data {"to":"a@b.c"}
 ✓ src/tools/replay-dead-letters.spec.ts > replayDeadLetters > moves every dead letter back to the notifications queue and acks it once confirmed
 ✓ src/tools/replay-dead-letters.spec.ts > replayDeadLetters > replays at most the number of messages present when it started
 ✓ src/tools/replay-dead-letters.spec.ts > replayDeadLetters > puts a message back into the dead-letter queue when it cannot be republished
 ✓ src/tools/replay-dead-letters.spec.ts > replayDeadLetters > does nothing when the dead-letter queue is empty
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > sends the welcome email to the user
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > sends the account-deleted email to the user
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > sends a critical alert to the admin address
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > suppresses repeated identical critical alerts inside the throttle window
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > sends the same critical alert again after the window
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > does not throttle different critical errors
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > never throttles user notifications
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > caps the number of distinct critical alerts per window
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > rejects when a channel fails
 ✓ src/notifications/notification-dispatcher.spec.ts > NotificationDispatcher > lets a retry send a critical alert whose first send failed
 ✓ src/notifications/channels/email.channel.spec.ts > EmailChannel > gives up on an unreachable or silent SMTP server within seconds
 ✓ src/notifications/channels/email.channel.spec.ts > EmailChannel > sends the message from MAIL_FROM
 ✓ src/notifications/channels/email.channel.spec.ts > EmailChannel > connects without TLS and without a login by default (Mailpit)
 ✓ src/notifications/channels/email.channel.spec.ts > EmailChannel > uses TLS and the SMTP login when configured
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts the values from .env.example
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires RABBITMQ_URL
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts only amqp and amqps URLs
 ✓ src/config/env.validation.spec.ts > envValidationSchema > defaults MAIL_PORT to 1025
 ✓ src/config/env.validation.spec.ts > envValidationSchema > defaults MAIL_SECURE to false and accepts no SMTP login
 ✓ src/config/env.validation.spec.ts > envValidationSchema > accepts TLS with an SMTP login
 ✓ src/config/env.validation.spec.ts > envValidationSchema > requires MAIL_USER and MAIL_PASSWORD together
 ✓ src/config/env.validation.spec.ts > envValidationSchema > defaults RETRY_DELAYS_MS to 1, 2 and 4 seconds
 ✓ src/config/env.validation.spec.ts > envValidationSchema > parses RETRY_DELAYS_MS="10000, 60000, 300000"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > parses RETRY_DELAYS_MS=""
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects RETRY_DELAYS_MS="1000,abc"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects RETRY_DELAYS_MS="-5"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > rejects RETRY_DELAYS_MS="1000,,2000"
 ✓ src/config/env.validation.spec.ts > envValidationSchema > treats empty MAIL_USER and MAIL_PASSWORD as not set
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > dispatches the event and acks the message
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > routes each pattern to its event type
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > acks a throttled critical alert
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > retries a failed send and acks once it succeeds
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > dead-letters the message after the last retry, logging no address
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > waits between retries with the configured delays
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > dead-letters an invalid payload at once without dispatching
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > does not resend when the ack fails
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > survives a failing nack after the last retry
 ✓ src/notifications/notifications.consumer.spec.ts > NotificationsConsumer > never logs an address quoted in the error message
 Test Files  6 passed (6)
      Tests  56 passed (56)
```

## AI-assisted development

The project was built with Claude Code:
- [`CLAUDE.md`](CLAUDE.md) holds the context and rules for the AI.
- `.claude/settings.json` holds the permissions.
- `.claude/skills/` contains the project skills (`nest-feature-module`, `typeorm-migration`).
- `.mcp.json` registers a PostgreSQL MCP server ([Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp)) so Claude can inspect the dev database: schema, data, `EXPLAIN` plans, index advice. It runs in Docker in `--access-mode=restricted` (read-only transactions), and connects to the compose `postgres` on `localhost:5432` with the `DB_*` variables from the shell, falling back to the dev defaults (`pizza`/`pizza`/`pizza`). Start the database first (`docker compose up -d postgres`); Claude Code asks once to approve the server. Point it only at a dev database: query results go to the model.
