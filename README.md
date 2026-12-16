# Pizza Delivery API

A REST API for a pizza delivery service. Customers browse **pizzas**, fill a **cart** and place **orders** (delivery or pickup, cash or card, an optional **promo code**); admins manage the menu, ingredients, promo codes and order statuses, and see **analytics**. Users and pizzas are soft-deleted, so order history stays intact. Authentication runs on **AWS Cognito** and pizza images are stored in **AWS S3**; locally both run in emulators inside docker compose, so no AWS account is needed (see [AWS: Cognito and S3](#aws-cognito-and-s3)). Two roles (`admin`, `user`), see [Authentication](#authentication). Emails (registration, account deletion, critical errors) are sent by a separate **notification microservice** (`notification-service/`) that consumes events the API publishes to **RabbitMQ** (the task's Super Additional Requirement ★, see [Notifications (microservice)](#notifications-microservice)).

**Stack:** Node.js 24, NestJS 12, TypeScript 6 (strict), PostgreSQL 16 with TypeORM 1.x (migrations), AWS SDK v3 (`client-cognito-identity-provider`, `client-s3`) + aws-jwt-verify (auth and storage), class-validator (validation), `@nestjs/microservices` with RabbitMQ (events), nestjs-pino (logs), Vitest + unplugin-swc (tests), Swagger (docs), Docker Compose (app, PostgreSQL, Mailpit, moto, cognito-local, RabbitMQ, notification-service). `notification-service` adds nodemailer (email) and amqplib.

**API docs (Swagger UI):** <http://localhost:3000/docs> (raw OpenAPI JSON at `/docs-json`; generated from the code by the Swagger CLI plugin).

## Contents

1. [Architecture](#architecture)
2. [Data model](#data-model)
3. [Order state machine](#order-state-machine)
4. [Concurrency and atomicity](#concurrency-and-atomicity)
5. [Indexes and constraints](#indexes-and-constraints)
6. [Authentication](#authentication)
7. [AWS: Cognito and S3](#aws-cognito-and-s3)
8. [Notifications (microservice)](#notifications-microservice)
9. [API endpoints](#api-endpoints)
10. [Error format](#error-format)
11. [Environment variables](#environment-variables)
12. [Run with Docker](#run-with-docker)
13. [Run locally](#run-locally)
14. [Tests](#tests)
15. [AI-assisted development](#ai-assisted-development)

## Architecture

The app is a modular monolith (`src/modules/*`). Each module is layered **Controller → Service → Repository**, and each layer only talks to the one below it. Modules talk to each other only through exported services. All Cognito calls go through `CognitoService`, and images through the `StorageService` abstraction: business code never uses the AWS SDK directly, and local vs AWS differs only by env, never by code branches. Emails are not sent by the API: it only publishes events, and `notification-service` sends them. The rules for AI-assisted work are in [`CLAUDE.md`](CLAUDE.md).

```mermaid
flowchart TD
    Client([HTTP client]) --> Guards["common/guards<br/>JwtAuthGuard (Cognito token), RolesGuard, ThrottlerGuard"]
    Guards --> Pipe["ValidationPipe<br/>class-validator DTOs"]
    Pipe --> Controllers["modules/*/*.controller.ts<br/>routes, DTOs, roles, Swagger"]
    Controllers --> Services["modules/*/*.service.ts<br/>business rules, transactions"]
    Services --> Repos["TypeORM repositories<br/>entities, QueryBuilder, raw SQL"]
    Repos --> DB[(PostgreSQL)]
    Services -.-> Cognito["CognitoService<br/>AWS Cognito / cognito-local"]
    Services -.-> Storage["StorageService → S3StorageService<br/>AWS S3 / moto"]
    Services -.-> Notify["NotificationService<br/>publishes events"]
    Notify --> MQ[(RabbitMQ<br/>queue notifications)]
    MQ --> NS["notification-service<br/>consumer, dispatcher, email channel"]
    NS --> SMTP([SMTP: Mailpit / mail server])
```

### Folder structure

```
src/
  main.ts              bootstrap: global prefix /api, trust proxy, helmet, CORS, Swagger
  app.module.ts        modules, global guards, pipe, interceptor and filter
  common/              guards (Cognito token, roles), decorators (@Public, @Roles, @CurrentUser), exception filter,
                       pagination, throttling, money helpers, validation decorators
  config/              env validation (Joi)
  database/            data source, migrations, admin seed
  modules/
    auth/              register, login, OAuth2 token for Swagger, refresh, logout, session revocation
    cognito/           CognitoService (every Cognito call), CognitoTokenVerifier (aws-jwt-verify)
    users/             profile, password change, account delete, admin user list
    pizzas/            pizzas, ingredients, image upload
    cart/              cart items
    promo-codes/       promo codes
    orders/            checkout, order lists, status changes
    analytics/         top pizza, high-value customers
    storage/           StorageService and its S3 implementation
    notifications/     NotificationService: publishes events to RabbitMQ; the event contract
    health/            GET /api/health
docker/
  entrypoint.sh        runs migrations, seeds the admin, starts the app (container)
  aws-init.sh          creates the bucket in moto (compose)
  cognito-local/       user pool and app client of the emulator
scripts/               aws-setup.sh / aws-teardown.sh: resources in a real AWS account
notification-service/  separate Nest microservice (own package.json, Dockerfile, tests)
  src/contracts/       the event contract (a copy of the API's notification-events.ts)
  src/notifications/   consumer (ack, retry, dead-letter), dispatcher (texts, alert throttling), channels (email)
  src/tools/           dlq:replay (moves dead letters back to the queue)
```

### Request lifecycle

Order of processing for a request to `/api/...`:

0. With `TRUST_PROXY` set, Express takes the client IP from `X-Forwarded-For`, so rate limits and logs see the client, not the proxy.
1. `helmet` sets security headers; CORS is enabled only for the origins in `CORS_ORIGINS`.
2. pino logs the request.
3. `JwtAuthGuard` verifies the Cognito access token on every route without `@Public()` and loads the user by `cognito_sub` (401; 503 when the token cannot be checked because Cognito's JWKS is unreachable). Rejected tokens are counted per IP (429 after 100/min).
4. `RolesGuard` checks `@Roles(Role.ADMIN)` (403).
5. `ThrottlerGuard` applies the rate limits (429). It runs after authentication, so the general limit is counted per user.
6. `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) validates and converts params, query and body. Invalid input stops here with a 400.
7. The controller calls a service and returns the result; `ClassSerializerInterceptor` hides `@Exclude()` fields such as `refreshTokenHash`.
8. `AllExceptionsFilter` turns every error into the JSON [error format](#error-format); a 5xx also publishes a critical-error event (an email to the admin).

## Data model

Table and column names are snake_case; ids are UUIDs; timestamps are `timestamptz`. Money is `numeric(10,2)`, converted to numbers by a transformer and calculated through `roundMoney()`.

### User (table `users`)

Passwords are not stored here: they live only in Cognito.

| Column | Type | Notes |
|---|---|---|
| `email` | varchar(255) | unique among active accounts (partial unique index); also the Cognito username |
| `cognito_sub` | varchar(64) or null | the Cognito user's `sub`; unique among active accounts |
| `first_name`, `last_name` | varchar(100) | required |
| `role` | enum | `admin` or `user` (default); kept in the DB, not in Cognito groups, so role changes apply at once |
| `refresh_token_hash` | varchar or null | SHA-256 of the current refresh token, never returned |
| `sessions_revoked_at` | timestamptz or null | set on logout and password change; older sessions are rejected |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz or null | soft delete |

### Pizza (table `pizzas`) and Ingredient (table `ingredients`)

| Column | Type | Notes |
|---|---|---|
| `name` | varchar(100) | required |
| `description` | text | up to 2000 characters, default empty |
| `price` | numeric(10,2) | positive, at most 10 000 |
| `image_path` | varchar or null | the S3 object key (`pizzas/<uuid>.png`); the API returns `imageUrl` = `AWS_S3_PUBLIC_URL` + `/` + key |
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
- **Accounts created before the move to Cognito.** The migration drops `password_hash`, and passwords cannot be moved to Cognito. Only the admin is linked again (by the seed). Other existing accounts can neither log in (no Cognito user) nor register again (the email is taken in the DB): they need a new account or an admin-side reset. Migrating them was out of scope.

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

| Operation | Touched | How it is made safe |
|---|---|---|
| checkout | cart items + order + order items | transaction; cart rows locked `FOR UPDATE OF cart_items`; a second parallel checkout sees an empty cart; 409 if the cart changed |
| status change | order | compare-and-set `UPDATE ... WHERE status = <checked status>`; 409 if another admin changed it first |
| add to cart | cart item | one `INSERT ... SELECT FROM pizzas ... FOR SHARE ON CONFLICT DO UPDATE` |
| pizza delete | carts + pizza + S3 object | transaction holding the pizza row lock `FOR UPDATE`; rolled back if `DeleteObject` fails |
| image upload | pizza + S3 object | transaction holding the pizza row lock; new object removed on failure, old object removed after commit |
| account delete | cart + user + Cognito user | transaction, `AdminDeleteUser` last; rolled back if Cognito fails |
| registration | Cognito user + user | the Cognito user is deleted again if the password or the DB insert fails |
| refresh token | user | only the token whose SHA-256 is stored is accepted; the new token's hash replaces it |
| logout / password change | user (+ Cognito password) | `sessions_revoked_at` and `refresh_token_hash` in one UPDATE; a password change revokes the sessions before it sets the new password in Cognito |

**Checkout.** The cart rows are read `FOR UPDATE`, so a parallel quantity change either lands before the order or waits for it. The order, its items (with price snapshots) and the cart cleanup run in one transaction. If fewer cart rows are deleted than were read, the transaction rolls back with 409 instead of creating an order for a stale cart.

**Pizza delete.** In one transaction: lock the pizza, remove it from carts, clear `image_path`, soft-delete the pizza, then `DeleteObject` in S3. If S3 fails (network, missing permission), every DB change is rolled back and the API returns 500. S3 treats deleting a missing key as success, so a lost object can never make a pizza undeletable. Known limit: S3 is not part of the DB transaction, so if the COMMIT itself fails after the object was deleted, the pizza stays active without its image (a re-upload fixes it). In AWS the bucket is versioned (`aws-setup.sh`), so a deleted object can be restored.

**Account delete.** Cart items are deleted and the user soft-deleted in one transaction, `AdminDeleteUser` last; if Cognito fails, everything rolls back (500). Known limit: if the COMMIT itself fails after that, the DB account stays without a Cognito user and can no longer log in.

**Registration.** If setting the password or the DB insert fails after `AdminCreateUser`, the Cognito user is deleted again, so the email is not blocked; if even that fails, its `sub` is logged for manual cleanup.

**Cart and delete.** Adding to the cart takes a `FOR SHARE` lock on the pizza and deleting it takes `FOR UPDATE`, so an add and a delete running at the same time are serialized and never leave a cart item of a deleted pizza. Parallel adds of the same pizza neither fail nor lose quantity.

## Indexes and constraints

Created by the migrations in `src/database/migrations` (`synchronize` is never used).

| Table | Index / constraint | Serves |
|---|---|---|
| users | `UQ_users_email_active` unique on `email` where `deleted_at IS NULL` | one active account per email (409) |
| users | `UQ_users_cognito_sub_active` unique on `cognito_sub` where `deleted_at IS NULL` | the token → user lookup on every request |
| ingredients | unique `name` | duplicate ingredient protection (409) |
| promo_codes | unique `code`; `CHECK discount_percent BETWEEN 1 AND 100`; `CHECK valid_to > valid_from` | duplicate codes (409), valid data |
| cart_items | unique `(user_id, pizza_id)`; `CHECK quantity > 0` | the upsert in "add to cart" |
| orders | `IDX_orders_user_id` | a user's orders |
| orders | `IDX_orders_created_at` | order lists (newest first), the analytics month range |
| pizza_ingredients | `pizza_id`, `ingredient_id` | the many-to-many join |

Pagination always ends the sort with a unique column (`id`), so pages never repeat or skip rows with equal names.

## Authentication

Every `/api` endpoint needs a Cognito access token in the `Authorization: Bearer <token>` header, except `/auth/register`, `/auth/login`, `/auth/token`, `/auth/refresh` and `/health`. Pizza images are public S3 URLs (`<img src>` cannot send a token, and images are not sensitive).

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

- **Through the API.** The API keeps its own auth endpoints and calls Cognito (`AdminCreateUser` + `AdminSetUserPassword` to register, `InitiateAuth` to log in and refresh, `AdminDeleteUser`), so Swagger and any client work the same with the emulator and with AWS. Self sign-up is disabled in the pool: users are created only by the API. cognito-local ignores that setting, so the API also removes an `UNCONFIRMED` user (only a direct `SignUp` at Cognito creates one) when someone registers that email.
- **Passwords** live only in Cognito (pool policy: at least 8 characters). The API keeps the limit of 72 **bytes** in UTF-8.
- **Token verification.** `JwtAuthGuard` verifies the access token with `aws-jwt-verify` (JWKS signature, issuer, expiry, `token_use=access`, `client_id`), then loads the user by `sub`: a deleted user gets 401. A JWKS or network outage is not the client's fault: it answers 503 (and sends the alert) instead of a 401 that would end the session, and is not counted toward the invalid-token limit.
- **Tokens**: a Cognito access token (15 min) and a refresh token. `/auth/refresh` accepts only the refresh token whose SHA-256 is stored for the user. One refresh token is stored per user, so logging in on a new device ends the previous session (a deliberate single-session design).
- **Session revocation.** Cognito alone does not stop an access token before it expires, and cognito-local has no global sign-out and resets `auth_time` on every refresh, so revocation lives in the app and works the same everywhere. Logout and password change set `sessions_revoked_at` and clear `refresh_token_hash` in one UPDATE; access tokens whose `auth_time` is not after `sessions_revoked_at` are rejected. A password change revokes the sessions first and then sets the new password in Cognito: if that fails, the user only logs in again, and old tokens can never outlive the old password. In AWS `auth_time` is the original sign-in, so this also rejects tokens someone refreshed directly at Cognito. `auth_time` has second precision: a login in the same second as a logout would get an already-revoked session, so it is refused with 429 ("try again in a second"). Known local-only limit: a client that calls cognito-local directly (not this API) with an old refresh token gets a token that passes.
- **Rate limits**: 100 requests/min per signed-in user (per IP for anonymous requests). Register, login and token have a second limit of 10/min per IP **+ email**; password change has the same limit per user, so a stolen access token cannot be used to guess the current password (in AWS, failed attempts could also lock the owner out of Cognito). Requests with a missing, invalid or revoked token are counted by the guard itself, 100/min per IP, then 429. Behind a reverse proxy set `TRUST_PROXY`; never without one, as clients could then fake their IP.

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

On every container start (and with `npm run seed` locally) the seed creates the admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD`, in Cognito and in the DB. It never promotes an account it did not create: if `ADMIN_EMAIL` belongs to an existing non-admin account, the seed refuses and logs it. A Cognito user without an active row is taken over with `ADMIN_PASSWORD`. The `.env.example` password `Admin123!` is accepted only for local development: with `NODE_ENV=production` both the seed and the app refuse to start with it.

## AWS: Cognito and S3

The code is the same in both environments; only the env differs (`AWS_*_ENDPOINT` set = emulator, empty = AWS).

### Local emulators

- **Cognito → [cognito-local](https://github.com/jagregory/cognito-local).** The user pool and the app client come from `docker/cognito-local` with fixed ids (pool `local_pizza`, client `pizzaclientlocal`), copied into the `cognito-data` volume on first start; users persist there. Tokens carry the issuer `http://localhost:9229/local_pizza`.
- **S3 → [moto](https://github.com/getmoto/moto) server.** It keeps everything in memory: uploaded images and the bucket itself are lost when the `moto` container restarts. `aws-init` creates the bucket only during `docker compose up`, so after a restart of `moto` run `docker compose up -d` again (or `docker compose run --rm aws-init`); until then uploads fail with 500.
- **Why not LocalStack:** since 2026-03-23 every LocalStack image needs an account auth token, and Cognito was never in the free tier. Both emulators above run without any account.
- To reset local users, remove the volume: `docker compose rm -sf cognito-local && docker volume rm nestjs-practice_cognito-data`. DB users then cannot log in until re-registered (the admin is recreated by the seed).

### Running against real AWS

> Status: the AWS path is covered by unit tests and checked against the AWS documentation. It has **not yet been verified against a real AWS account** (planned once an account is available).

`docker compose up` always uses the emulators (the app container pins its `AWS_*` values in `docker-compose.yml`), so against real AWS the API runs with npm, with PostgreSQL and Mailpit still from compose.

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
   docker compose up -d postgres mailpit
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

`InitiateAuth` is a public app-client call and needs no IAM permission.

**Public images.** `imageUrl` = `AWS_S3_PUBLIC_URL` + key. In AWS the bucket allows public read on `pizzas/*` only; behind CloudFront, point `AWS_S3_PUBLIC_URL` at the distribution.

## Notifications (microservice)

```
API ──emit(event)──▶ RabbitMQ queue "notifications" ──▶ notification-service ──SMTP──▶ Mailpit / mail server
                              │ (failed after the retries, or invalid)
                              ▼
                     "notifications.dlq" (7 days, max 10 000)
```

- **Events.** `user.registered` (welcome email), `user.deleted` (goodbye email) and `system.critical-error` (an alert to `ADMIN_ALERT_EMAIL` on any 5xx). The API's `NotificationService.notify(event)` publishes the event with `@nestjs/microservices` to the durable queue `notifications` as a persistent message: pattern = event type, data = the event without its type. The callers (registration, account delete, the exception filter) did not change when email moved out of the API.
- **No publish guarantee (a deliberate choice).** Publishing is fire-and-forget: a request never waits for or fails because of the broker. While RabbitMQ is unavailable an event is dropped at once and logged as lost; it is not buffered, so memory does not grow during an outage and no burst of stale alerts follows it. A publish the broker does not confirm within 2 s is logged as lost too. The API starts without RabbitMQ and connects as soon as it is up (retry every 5 s). A transactional outbox would add the guarantee if it is ever needed, without changing the callers.
- **Consumer.** Manual ack, prefetch 10. A message is acked only once handled: sent, or deliberately throttled. A failed send is retried after 1, 2 and 4 s by default (`RETRY_DELAYS_MS`, e.g. `10000,60000,300000` to ride out a longer SMTP outage; SMTP timeouts 10/10/30 s), then rejected without requeue, and RabbitMQ moves it to `notifications.dlq`. A message that does not match the contract (wrong fields, not JSON, unknown pattern) goes there at once, so a poison message is never retried in a loop. Delivery is at-least-once: a message being sent while the service stops, or whose ack fails because RabbitMQ restarted, is redelivered (and may arrive twice); the service never resends on its own after a successful send.
- **Dead-letter queue.** Inspect it in the RabbitMQ UI (Queues → `notifications.dlq` → Get messages). Once the cause is fixed (e.g. the SMTP server is back), `npm run dlq:replay` in `notification-service/` (or `docker compose exec notification-service npm run dlq:replay`) moves the dead letters back to `notifications`: only the messages present when it starts, so one that fails again is not replayed in a loop, and each is removed from the DLQ only after RabbitMQ confirmed the republish. Its messages hold emails and first names, also of deleted users, so they expire after 7 days and the queue keeps at most 10 000. RabbitMQ data is in the `rabbitmq-data` volume.
- **Critical alerts.** Identical alerts (same route template, e.g. `GET /api/pizzas/:id`, and message) are sent once per 5 minutes, and at most 20 different alerts per window, so an error storm does not flood the admin mailbox; ids and query strings cannot multiply the emails. The window lives in the service's memory, so it applies per instance. An alert whose send failed can be sent by the retry.
- **Channels.** The dispatcher sends each message through every registered `NotificationChannel` (`NOTIFICATION_CHANNELS`); email (nodemailer) is the only one today. A Slack channel would be a new implementation, with no change to the API.
- **Privacy.** Recipient addresses are never logged, by either side; SMTP error replies are logged with their codes and addresses masked.
- **Contract.** The API and the service are separate packages, so the event contract (queue names and arguments, event types) is the file `notification-events.ts` in both. The two copies must be identical: a test in the API fails when they differ. Change them together.

## API endpoints

Base path: `/api`. Lists (users, pizzas, orders) accept `page` (1–1000000, default 1) and `limit` (1–100, default 20) and return `{ items, meta }`. Full request and response schemas are in Swagger UI.

### Auth

| Method | Path | Description |
|---|---|---|
| POST | `/auth/register` | Public. Body `{ email, password, firstName, lastName }`. 409 if the email is taken |
| POST | `/auth/login` | Public. Returns `{ accessToken, refreshToken }` from Cognito |
| POST | `/auth/token` | Public. OAuth2 password grant for Swagger UI |
| POST | `/auth/refresh` | Public. Body `{ refreshToken }` |
| POST | `/auth/logout` | Revokes the refresh token and every access token |

### Profile and users

| Method | Path | Description |
|---|---|---|
| GET | `/users/me` | The current user |
| PATCH | `/users/me` | Edit first and last name |
| PATCH | `/users/me/password` | Body `{ currentPassword, newPassword }`. A wrong current password is 400. Logs out everywhere |
| DELETE | `/users/me` | Soft-delete the account and delete the Cognito user (orders stay); a goodbye email is sent |
| GET | `/users` | Admin. List, `search` by first or last name |
| GET | `/users/:id` | Admin. One user |
| GET | `/users/:id/orders` | Admin. Orders of a user, also of a deleted one |

### Pizzas and ingredients

| Method | Path | Description |
|---|---|---|
| GET | `/pizzas`, `/pizzas/:id` | List and details |
| POST | `/pizzas` | Admin. Body `{ name, description?, price, ingredientIds? }` (201) |
| PATCH | `/pizzas/:id` | Admin. Partial update |
| POST | `/pizzas/:id/image` | Admin. Multipart field `image`: JPEG, PNG or WEBP (checked by magic bytes), at most 5 MB; stored in S3 |
| DELETE | `/pizzas/:id` | Admin. Soft delete; removes it from carts and deletes the image from S3 |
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
| GET | `/analytics/top-pizza?month=YYYY-MM` | Admin. The most ordered pizza of the month (by quantity, non-cancelled orders; month bounds in UTC, years 1970–9999; ties: more orders, then the smaller pizza id) |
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
| 400 | validation failed, business rule broken (empty cart, invalid promo code, forbidden status transition, wrong current password), no image file sent, or text PostgreSQL cannot store (a NUL byte) |
| 401 | missing, invalid, expired or revoked token (also a token of another user pool or app client, or an ID token), or wrong login credentials |
| 403 | wrong role |
| 404 | entity not found |
| 409 | duplicate email, promo code or ingredient; cart changed during checkout; order status changed concurrently |
| 413 | image larger than 5 MB |
| 429 | too many requests (rate limit), also after too many requests with an invalid token, or a login in the same second as a logout |
| 500 | unexpected error (e.g. S3 or Cognito unreachable; a failed pizza or account delete is rolled back); a critical-error alert is published |
| 503 | the token cannot be checked (Cognito JWKS unreachable); not counted as an invalid token, an alert is published |

The alert emails are throttled by `notification-service` (see [Notifications (microservice)](#notifications-microservice)). On a 5xx only the error name, message, SQLSTATE code and stack are logged: a database error's SQL parameters (emails and token hashes) never reach the logs.

## Environment variables

Validated at start-up with Joi (`src/config/env.validation.ts`). The app refuses to start with an invalid config, and in production also with the `.env.example` admin password. `.env.example` lists every variable with values for the local emulators.

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | no | `3000` | HTTP port |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | yes | `.env.example`: `localhost`, `5432`, `pizza`, `pizza`, `pizza` | PostgreSQL connection |
| `AWS_REGION` | yes | `.env.example`: `eu-central-1` | AWS region |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | no | `.env.example`: `test`, `test` | read by the AWS SDK; any value for the emulators, unset in AWS (IAM role) |
| `AWS_S3_MEDIA_BUCKET` | yes | `.env.example`: `pizza-media` | bucket for pizza images |
| `AWS_S3_ENDPOINT` | no | `.env.example`: `http://localhost:5000` | S3 emulator URL; empty = real S3 |
| `AWS_S3_FORCE_PATH_STYLE` | no | `false` (`.env.example`: `true`) | path-style S3 URLs (emulators) |
| `AWS_S3_PUBLIC_URL` | yes | `.env.example`: `http://localhost:5000/pizza-media` | public base URL of the images (bucket URL or CloudFront) |
| `AWS_COGNITO_USER_POOL_ID`, `AWS_COGNITO_CLIENT_ID` | yes | `.env.example`: `local_pizza`, `pizzaclientlocal` | user pool and app client (no client secret) |
| `AWS_COGNITO_ENDPOINT` | no | `.env.example`: `http://localhost:9229` | Cognito emulator URL; empty = real Cognito |
| `AWS_COGNITO_ISSUER` | no | empty | expected token issuer; empty = derived from the endpoint, or the AWS issuer (compose sets it for the app container) |
| `RABBITMQ_URL` | yes | `.env.example`: `amqp://pizza:pizza@localhost:5672` | RabbitMQ for notification events (`amqp://` or `amqps://`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | yes | `.env.example`: `admin@pizza.local`, `Admin123!` | the seeded administrator (the example password is refused in production) |
| `CORS_ORIGINS` | no | empty | comma-separated origins allowed by CORS (empty = CORS off) |
| `SWAGGER_ENABLED` | no | `true` | serve Swagger UI at `/docs` |
| `TRUST_PROXY` | no | empty | Express `trust proxy` behind a reverse proxy: `1` (hops), `true` or trusted addresses; empty = off |

`notification-service` has its own `.env.example` (in docker compose the values come from `docker-compose.yml`):

| Variable | Required | Default | Description |
|---|---|---|---|
| `RABBITMQ_URL` | yes | `.env.example`: `amqp://pizza:pizza@localhost:5672` | RabbitMQ to consume from |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | host and from: yes | port `1025`; `.env.example`: `localhost`, `Pizza Delivery <no-reply@pizza.local>` | SMTP settings |
| `MAIL_SECURE` | no | `false` | TLS from the start (port 465); port 587 upgrades with STARTTLS when the server offers it |
| `MAIL_USER`, `MAIL_PASSWORD` | no | — | SMTP login for a real mail provider; both or neither (Mailpit needs none) |
| `RETRY_DELAYS_MS` | no | `1000,2000,4000` | pauses before each retry of a failed send, comma-separated; then the message is dead-lettered |
| `ADMIN_ALERT_EMAIL` | yes | `.env.example`: `alerts@pizza.local` | receives critical-error emails |
| `NODE_ENV` | no | `development` | environment name |

Compose also reads `RABBITMQ_USER` / `RABBITMQ_PASSWORD` (default `pizza` / `pizza`) for the broker and both services.

## Run with Docker

Requires Docker with Compose v2. No AWS account is needed: compose runs the emulators.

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
| PostgreSQL | localhost:5432 (`pizza` / `pizza`) |
| S3 emulator (moto) | http://localhost:5000 (bucket `pizza-media`) |
| Cognito emulator (cognito-local) | http://localhost:9229 (pool `local_pizza`, client `pizzaclientlocal`) |
| RabbitMQ management UI | http://localhost:15672 (`pizza` / `pizza`; AMQP on 5672) |
| notification-service | no HTTP port: consumes the `notifications` queue |

What compose sets up:

- **postgres** (`postgres:16-alpine`) keeps its data in the `pgdata` volume and has a `pg_isready` health check.
- **mailpit** catches every email (web UI on port 8025, SMTP on 1025).
- **moto** (S3) and **cognito-local** (Cognito) emulate AWS; **aws-init** creates the bucket in moto and exits.
- **rabbitmq** (`rabbitmq:4.4.2-management`) keeps its data in the `rabbitmq-data` volume and has a health check.
- **notification-service** is built from `notification-service/Dockerfile` (multi-stage, non-root) and starts once RabbitMQ is healthy; it sends the emails to Mailpit.
- **app** is built from the multi-stage `Dockerfile`: the `node:24-alpine` runtime stage has only production dependencies and `dist/`, and runs as the non-root `node` user. It starts after PostgreSQL is healthy, the bucket exists and RabbitMQ has started; `docker/entrypoint.sh` runs the migrations, seeds the admin (in Cognito and the DB) and starts the app. A health check calls `/api/health`.
- Everything except the API is published on `127.0.0.1` only, so it is not reachable from other machines.

## Run locally

Requires Node.js 24 and Docker (for PostgreSQL, Mailpit, the AWS emulators, RabbitMQ and the notification service).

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
| `npm run start:dev` | dev server with watch |
| `npm test` | unit tests (Vitest) |
| `npm run test:cov` | tests with coverage |
| `npm run lint` | ESLint |
| `npm run build` | compile to `dist/` |
| `npm run migration:generate -- src/database/migrations/<Name>` | generate a migration from entity changes |
| `npm run migration:run` / `migration:revert` | apply / roll back migrations |
| `npm run seed` | create the admin (Cognito + DB) from `ADMIN_EMAIL` / `ADMIN_PASSWORD` |

To run against real AWS instead, see [Running against real AWS](#running-against-real-aws).

To work on the notification service itself, stop its container and run it from source (it has its own `package.json`, tests and lint):

```bash
docker compose stop notification-service
cd notification-service
npm install
cp .env.example .env
npm run start:dev      # or: npm test, npm run lint, npm run build, npm run dlq:replay
```

## Tests

```bash
npm test                              # API unit tests
npm run test:cov                      # with coverage
cd notification-service && npm test   # the notification service
```

The unit tests (Vitest) construct each service directly with mocked repositories and AWS clients (`vi.fn()`). They cover the shopping cart (required: view, add, change quantity, remove, plus quantity validation), checkout (including the double-submit race and cart row locks), admin order filters, order status compare-and-set, pizza deletion and image upload (row lock, rollback, no orphan S3 objects), promo-code rules, analytics, admin access to orders of deleted users, Cognito integration (registration with cleanup, login, refresh, error mapping), token verification (emulator and AWS issuers, wrong pool or client, ID tokens), session revocation, password change, account deletion with rollback, the admin seed, S3 storage (emulator and AWS settings), the RabbitMQ publisher (fire-and-forget, reconnect, lost events), the event contract (both copies identical), DTO validation, env checks, Swagger common responses and the error-mapping filter.

The notification service has its own suite: event parsing, ack, retry and dead-letter (including a failed ack and masked addresses), the DLQ replay, email texts and alert throttling, SMTP timeouts, TLS and login, and env validation.

Result of the last run:

```text
API:                  Test Files  23 passed (23)   Tests  244 passed (244)
notification-service: Test Files   6 passed (6)    Tests   56 passed (56)
```

## AI-assisted development

The project was built with Claude Code:
- [`CLAUDE.md`](CLAUDE.md) holds the context and rules for the AI.
- `.claude/settings.json` holds the permissions.
- `.claude/skills/` contains the project skills (`nest-feature-module`, `typeorm-migration`).
- `.mcp.json` registers a PostgreSQL MCP server ([Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp)) so Claude can inspect the dev database: schema, data, `EXPLAIN` plans, index advice. It runs in Docker in `--access-mode=restricted` (read-only transactions), and connects to the compose `postgres` on `localhost:5432` with the `DB_*` variables from the shell, falling back to the dev defaults (`pizza`/`pizza`/`pizza`). Start the database first (`docker compose up -d postgres`); Claude Code asks once to approve the server. Point it only at a dev database: query results go to the model.
